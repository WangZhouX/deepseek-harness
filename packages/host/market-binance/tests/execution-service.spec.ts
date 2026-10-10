import { Context } from '@deepseek-ai/cordis'
import { setImmediate as nextEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TradingMarket, { Config } from '../src/index.ts'
import { executionDepth, executionExchangeInfo, executionPremiumIndex } from './fixtures/execution.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(markets: Config['markets'] = ['usdm']) {
  const ctx = new Context()
  const fiber = await ctx.plugin(TradingMarket, Config({
    usdmBaseUrl: 'https://future.test', coinmBaseUrl: 'https://coin.test', spotBaseUrl: 'https://spot.test', optionsBaseUrl: 'https://options.test',
    markets, timeoutMs: 1000, refreshIntervalMs: 60000, cacheTtlMs: 10000, candleCacheTtlMs: 3000, candleCacheMaxEntries: 64,
    analyticsCacheTtlMs: 3000, analyticsCacheMaxEntries: 64,
    bookSampleIntervalMs: 5000, bookSampleMaxEntries: 120, bookMarketMaxEntries: 16,
  }))
  cleanup.push(async () => { await ctx.fiber.dispose() })
  return { ctx, fiber, service: ctx.tradingMarket }
}

function upstream() {
  const fetcher = vi.fn((input: string | URL | Request, _init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const body = url.pathname.endsWith('/exchangeInfo') ? executionExchangeInfo()
      : url.pathname.endsWith('/depth') ? executionDepth() : executionPremiumIndex()
    return Promise.resolve(Response.json(body))
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('公开美元本位执行报价服务', () => {
  it('通过注入读取完整执行报价，十进制原文不经过浮点往返', async () => {
    const fetcher = upstream()
    const { ctx } = await mount()
    const quote = await ctx.tradingMarket.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)
    expect(quote).toMatchObject({ symbol: 'BTCUSDT', markPrice: '100.000000000000000001', exchangeTime: 1100,
      rules: { priceTick: '0.00000001', maxPrice: '999999999999999999.00' } })
    expect(fetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : input.toString())).toEqual([
      'https://future.test/fapi/v1/exchangeInfo',
      'https://future.test/fapi/v1/depth?symbol=BTCUSDT&limit=100',
      'https://future.test/fapi/v1/premiumIndex?symbol=BTCUSDT',
    ])
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET' && init.credentials === 'omit' && init.headers === undefined)).toBe(true)
    await ctx.tradingMarket.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)
    expect(fetcher).toHaveBeenCalledTimes(6)
  })

  it.each([{ markets: [] }, { markets: ['coinm'] }] as { markets: Config['markets'] }[])('美元本位禁用时零网络读取（%j）', async ({ markets }) => {
    const fetcher = upstream()
    const { service } = await mount(markets)
    await expect(service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)).rejects.toMatchObject({ code: 'disabled' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('已经取消的消费者不启动任何公开请求', async () => {
    const fetcher = upstream()
    const { service } = await mount()
    const controller = new AbortController()
    controller.abort(new Error('执行消费者取消'))
    await expect(service.executionQuote({ symbol: 'BTCUSDT' }, controller.signal)).rejects.toThrow('执行消费者取消')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('未知合约保留结构化错误，网络失败不缓存且下次重新采集', async () => {
    const fetcher = upstream()
    const { service } = await mount()
    await expect(service.executionQuote({ symbol: 'MISSINGUSDT' }, new AbortController().signal)).rejects.toMatchObject({ code: 'not-found' })
    fetcher.mockRejectedValueOnce(new Error('公开源断开'))
    await expect(service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)).rejects.toMatchObject({ code: 'unavailable' })
    await expect(service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)).resolves.toMatchObject({ symbol: 'BTCUSDT' })
    expect(fetcher).toHaveBeenCalledTimes(9)
  })

  it('一个消费者取消不会结束另一个同代码消费者的独立采集', async () => {
    const fetcher = upstream()
    let firstSignal: AbortSignal | null | undefined
    fetcher.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
      firstSignal = init?.signal
      init?.signal?.addEventListener('abort', () => { reject(new Error('取消第一个请求')) }, { once: true })
    }))
    const { service } = await mount()
    const controller = new AbortController()
    const first = service.executionQuote({ symbol: 'BTCUSDT' }, controller.signal).catch((error: unknown) => error)
    await nextEventLoop()
    const second = service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)
    controller.abort(new Error('只取消第一个消费者'))
    expect(firstSignal?.aborted).toBe(true)
    expect(await first).toMatchObject({ message: '只取消第一个消费者' })
    await expect(second).resolves.toMatchObject({ symbol: 'BTCUSDT' })
  })

  it('卸载取消并排空所有执行请求，旧引用不能继续读取', async () => {
    const fetcher = upstream()
    let release: () => void = () => {}
    let responseSignal: AbortSignal | null | undefined
    fetcher.mockImplementationOnce((_input, init) => new Promise<Response>((resolve) => {
      responseSignal = init?.signal
      release = () => { resolve(Response.json(executionExchangeInfo())) }
    }))
    const { service, fiber } = await mount()
    const request = service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal).catch((error: unknown) => error)
    await nextEventLoop()
    let disposed = false
    const disposal = fiber.dispose().then(() => { disposed = true })
    await nextEventLoop()
    expect(responseSignal?.aborted).toBe(true)
    expect(disposed).toBe(false)
    release()
    expect(await request).toBeInstanceOf(Error)
    await disposal
    await expect(service.executionQuote({ symbol: 'BTCUSDT' }, new AbortController().signal)).rejects.toThrow('行情服务已卸载')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
