import { Context } from '@deepseek-ai/cordis'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setImmediate as nextEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TradingMarket, { CandleDataError, Config } from '../src/index.ts'
import type { CandleRequest } from '../src/index.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  try {
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

const contract = {
  symbol: 'BTCUSDT', pair: 'BTCUSDT', status: 'TRADING', contractStatus: 'TRADING',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  underlyingType: 'COIN', underlyingSubType: ['PoW'],
}

const fixtureConfig = {
  usdmBaseUrl: 'https://example.test', coinmBaseUrl: 'https://example.test', markets: ['usdm', 'coinm'],
  spotBaseUrl: 'https://example.test', optionsBaseUrl: 'https://example.test',
  timeoutMs: 2000, refreshIntervalMs: 60000, cacheTtlMs: 10000, candleCacheTtlMs: 3000, candleCacheMaxEntries: 64,
  analyticsCacheTtlMs: 3000, analyticsCacheMaxEntries: 64, bookSampleIntervalMs: 5000, bookSampleMaxEntries: 120, bookMarketMaxEntries: 16,
} satisfies Config

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

async function upstream() {
  const candleBody: unknown = [[1000, '100', '120', '90', '110', '2', 1999, '210', 3, '1', '100', '0']]
  const state = {
    fail: new Set<string>(), malformed: new Set<string>(), streamingFailure: false,
    stallBody: false, invalidJson: false, openBodies: 0, stall: false, requests: [] as string[],
    candles: candleBody,
    extraContracts: [] as (typeof contract)[],
  }
  const server = createServer((req, res) => {
    const path = req.url ?? ''
    state.requests.push(path)
    if (state.stall) return
    if (state.streamingFailure || state.stallBody) {
      state.openBodies++
      res.on('close', () => { state.openBodies-- })
      res.writeHead(state.streamingFailure ? 503 : 200, { 'content-type': 'application/json' }).write('{')
      return
    }
    if (state.invalidJson) { res.writeHead(200).end('{invalid'); return }
    if (state.fail.has(path)) { res.writeHead(503).end(); return }
    if (path.includes('/klines?')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state.candles))
      return
    }
    const body = state.malformed.has(path) ? { invalid: true } : path.endsWith('exchangeInfo')
      ? { symbols: [contract, ...state.extraContracts] }
      : [{ symbol: contract.symbol, lastPrice: '100', priceChangePercent: '2', volume: '1', quoteVolume: '100', baseVolume: '1' }]
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  cleanup.push(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('行情测试服务没有端口')
  return { state, url: `http://127.0.0.1:${address.port}` }
}

function config(url: string, overrides: Partial<Config> = {}): Config {
  return Config({ ...fixtureConfig, usdmBaseUrl: url, coinmBaseUrl: url, spotBaseUrl: url, optionsBaseUrl: url, ...overrides })
}

async function mount(settings: Config) {
  const ctx = new Context()
  const fiber = await ctx.plugin(TradingMarket, settings)
  cleanup.push(async () => { await ctx.fiber.dispose() })
  return { ctx, fiber, service: ctx.tradingMarket }
}

describe('共享行情服务', () => {
  it('并发消费者只发送一组请求并复用缓存，产品来源有明确名称', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    const views = await Promise.all([service.snapshot(), service.snapshot(), service.snapshot()])
    expect(target.state.requests.sort()).toEqual(['/dapi/v1/exchangeInfo', '/dapi/v1/ticker/24hr', '/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr'])
    expect(views[0]?.contracts.map(row => row.id)).toEqual(['usdm:BTCUSDT', 'coinm:BTCUSDT'])
    expect(views[0]?.sources).toMatchObject([
      { product: 'usdm', name: '币安 USDⓈ-M 合约', status: 'ready', error: null },
      { product: 'coinm', name: '币安 COIN-M 合约', status: 'ready', error: null },
    ])
    expect(views[0]?.sources.every(source => typeof source.lastSuccessfulAt === 'number')).toBe(true)
    expect(views[0]?.updatedAt).toBeTypeOf('number')
    expect(await service.snapshot()).toEqual(views[0])
    expect(target.state.requests).toHaveLength(4)
  })

  it('首次部分失败仍返回成功来源并将失败产品标为 error', async () => {
    const target = await upstream()
    target.state.fail.add('/dapi/v1/exchangeInfo')
    const { service } = await mount(config(target.url))
    const view = await service.snapshot()
    expect(view.contracts.map(row => row.product)).toEqual(['usdm'])
    expect(view.sources).toMatchObject([
      { status: 'ready' }, { status: 'error', lastSuccessfulAt: null },
    ])
    expect(view.sources[1]?.error).toContain('HTTP 503')
  })

  it('全部首次失败不会发布成功的空行情', async () => {
    const target = await upstream()
    target.state.malformed.add('/fapi/v1/exchangeInfo')
    target.state.malformed.add('/dapi/v1/ticker/24hr')
    const { service } = await mount(config(target.url))
    const view = await service.snapshot()
    expect(view.contracts).toEqual([])
    expect(view.updatedAt).toBeNull()
    expect(view.sources.map(source => source.status)).toEqual(['error', 'error'])
    expect(view.sources.every(source => source.error?.includes('行情响应'))).toBe(true)
  })

  it('HTTP 失败时取消持续发送的错误响应体', async () => {
    const target = await upstream()
    target.state.streamingFailure = true
    const { service } = await mount(config(target.url, { markets: ['usdm'] }))
    const source = (await service.snapshot()).sources[0]
    expect(source?.status).toBe('error')
    expect(source?.error).toContain('HTTP 503')
    expect(target.state.requests).toHaveLength(2)
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(0) }, { timeout: 2000 })
  })

  it('完整响应时限同样取消已经收到响应头的挂起 JSON 体', async () => {
    const target = await upstream()
    target.state.stallBody = true
    const { service } = await mount(config(target.url, { markets: ['usdm'], timeoutMs: 20 }))
    expect((await service.snapshot()).sources[0]?.error).toContain('超时')
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(0) })
  })

  it('无效 JSON 返回中文来源错误，并在失败缓存期内复用结果', async () => {
    const target = await upstream()
    target.state.invalidJson = true
    const { service } = await mount(config(target.url, { markets: ['usdm'] }))
    const first = await service.snapshot()
    expect(first.sources[0]?.error).toContain('不是有效 JSON')
    expect(await service.snapshot()).toEqual(first)
    expect(target.state.requests).toHaveLength(2)
  })

  it('失败缓存到达非零 TTL 时重试，并清除上一次错误', async () => {
    vi.useFakeTimers()
    let unavailable = true
    const fetcher = vi.fn(async (url: string | URL | Request) => unavailable
      ? new Response(null, { status: 503 })
      : new Response(JSON.stringify(requestUrl(url).endsWith('exchangeInfo') ? { symbols: [] } : [])))
    vi.stubGlobal('fetch', fetcher)
    const { service } = await mount(config('https://example.test', { markets: ['usdm'], cacheTtlMs: 100 }))
    expect((await service.snapshot()).sources[0]?.status).toBe('error')
    unavailable = false
    await vi.advanceTimersByTimeAsync(99)
    expect((await service.snapshot()).sources[0]?.status).toBe('error')
    expect(fetcher).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect((await service.snapshot()).sources[0]).toMatchObject({ status: 'ready', error: null })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('刷新失败保留各自上次成功的数据和时间，恢复后清除错误', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { cacheTtlMs: 0 }))
    const first = await service.snapshot()
    target.state.fail.add('/fapi/v1/ticker/24hr')
    const stale = await service.snapshot()
    expect(stale.contracts).toEqual(first.contracts)
    expect(stale.sources[0]).toMatchObject({ status: 'stale', lastSuccessfulAt: first.sources[0]?.lastSuccessfulAt })
    expect(stale.sources[0]?.error).toContain('HTTP 503')
    expect(stale.sources[1]?.status).toBe('ready')
    target.state.fail.clear()
    expect((await service.snapshot()).sources[0]).toMatchObject({ status: 'ready', error: null })
  })

  it('禁用产品不读取上游，全部禁用时保持 disabled', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { markets: [] }))
    expect(await service.snapshot()).toEqual({ contracts: [], sources: [
      { product: 'usdm', name: '币安 USDⓈ-M 合约', status: 'disabled', lastSuccessfulAt: null, error: null },
      { product: 'coinm', name: '币安 COIN-M 合约', status: 'disabled', lastSuccessfulAt: null, error: null },
    ], updatedAt: null })
    expect(target.state.requests).toEqual([])
  })

  it('请求超时以独立来源错误返回', async () => {
    const target = await upstream()
    target.state.stall = true
    const { service } = await mount(config(target.url, { timeoutMs: 20, markets: ['usdm'] }))
    const view = await service.snapshot()
    expect(view.sources[0]?.status).toBe('error')
    expect(view.sources[0]?.error).toContain('超时')
    expect(view.sources[1]?.status).toBe('disabled')
  })

  it('卸载取消在途请求并移除服务，持有旧引用也不能继续请求', async () => {
    const target = await upstream()
    target.state.stall = true
    const { ctx, fiber, service } = await mount(config(target.url))
    const pending = service.snapshot().catch((error: unknown) => error)
    await vi.waitFor(() => { expect(target.state.requests.length).toBeGreaterThan(0) })
    await fiber.dispose()
    expect(await pending).toBeInstanceOf(Error)
    expect(ctx.get('tradingMarket')).toBeUndefined()
    await expect(service.snapshot()).rejects.toThrow('已卸载')
  })

  it('卸载取消正在读取的 JSON 正文并等待响应连接关闭', async () => {
    const target = await upstream()
    target.state.stallBody = true
    const { fiber, service } = await mount(config(target.url, { markets: ['usdm'] }))
    const pending = service.snapshot().catch((error: unknown) => error)
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(2) })
    await fiber.dispose()
    expect(await pending).toBeInstanceOf(Error)
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(0) })
  })

  it('后台刷新受配置周期控制，卸载后不再触发', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(requestUrl(url).endsWith('exchangeInfo') ? { symbols: [] } : [])))
    vi.stubGlobal('fetch', fetcher)
    const { fiber, service } = await mount(config('https://example.test', { markets: ['usdm'], refreshIntervalMs: 100 }))
    await service.snapshot()
    expect(fetcher).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(100)
    expect(fetcher).toHaveBeenCalledTimes(4)
    await fiber.dispose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('后台周期与消费者重叠时仍等待同一组未完成请求', async () => {
    vi.useFakeTimers()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      await gate
      return new Response(JSON.stringify(requestUrl(url).endsWith('exchangeInfo') ? { symbols: [] } : []))
    })
    vi.stubGlobal('fetch', fetcher)
    const { service } = await mount(config('https://example.test', { markets: ['usdm'], refreshIntervalMs: 100 }))
    const first = service.snapshot()
    await vi.advanceTimersByTimeAsync(300)
    const second = service.snapshot()
    expect(fetcher).toHaveBeenCalledTimes(2)
    release()
    expect(await first).toEqual(await second)
  })

  it('卸载等待迟到成功响应，但不发布成功状态', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      await gate
      return new Response(JSON.stringify(requestUrl(url).endsWith('exchangeInfo') ? { symbols: [] } : []))
    })
    const { fiber, service } = await mount(config('https://example.test', { markets: ['usdm'] }))
    const pending = service.snapshot().catch((error: unknown) => error)
    let settled = false
    const disposal = fiber.dispose().then(() => { settled = true })
    await nextEventLoop()
    try {
      expect(settled).toBe(false)
    } finally {
      release()
    }
    await disposal
    expect(settled).toBe(true)
    expect(await pending).toBeInstanceOf(Error)
  })
})

describe('显式配置', () => {
  it.each([
    {}, { timeoutMs: 0 }, { timeoutMs: 1.2 }, { refreshIntervalMs: 0 }, { cacheTtlMs: -1 }, { markets: ['spot'] },
    { usdmBaseUrl: 'file:///tmp/test' }, { candleCacheTtlMs: -1 }, { candleCacheMaxEntries: 0 }, { candleCacheMaxEntries: 1.5 },
  ])('拒绝缺失或非法部署值 %j', (overrides) => {
    const input = Object.keys(overrides).length === 0 ? {} : { ...fixtureConfig, ...overrides }
    // @ts-expect-error 故意传入缺失或非法部署字段，验证配置拒绝外部无效输入。
    expect(() => Config(input)).toThrow()
  })

  it.each(['candleCacheTtlMs', 'candleCacheMaxEntries'])('K 线配置必须显式提供 %s', (field) => {
    const input = Object.fromEntries(Object.entries(fixtureConfig).filter(([name]) => name !== field))
    // @ts-expect-error 验证外部配置遗漏 K 线字段时显式拒绝。
    expect(() => Config(input)).toThrow()
  })

  it.each(['https://user:pass@example.test', 'https://example.test/?key=secret', 'https://example.test/#fragment'])('在激活时拒绝含隐式凭证或请求参数的地址 %s', async (url) => {
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    expect(() => new TradingMarket(ctx, config(url))).toThrow(/根地址/)
  })

  it('拒绝格式错误的根地址和重复产品配置', () => {
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    expect(() => new TradingMarket(ctx, config('https://['))).toThrow('根地址必须')
    expect(() => new TradingMarket(ctx, config('https://example.test', { markets: ['usdm', 'usdm'] }))).toThrow('不得重复')
  })
})

const candleRequest: CandleRequest = { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', limit: 100 }
const candleSignal = () => new AbortController().signal

describe('合约 K 线查询', () => {
  it('美元与币本位分别使用原生 GET 地址和完整查询参数', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    const usdm = await service.candles({ ...candleRequest, endTime: 2000 }, candleSignal())
    const coinm = await service.candles({ ...candleRequest, product: 'coinm', interval: '1M' }, candleSignal())
    expect(target.state.requests).toContain('/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=100&endTime=2000')
    expect(target.state.requests).toContain('/dapi/v1/klines?symbol=BTCUSDT&interval=1M&limit=100')
    expect(usdm).toMatchObject({ product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract: { id: 'usdm:BTCUSDT' }, source: { status: 'ready' } })
    expect(usdm.updatedAt).toBeTypeOf('number')
    expect(usdm.candles[0]?.volume).toEqual({ value: 2, unit: 'BTC', kind: 'base-asset' })
    expect(coinm.candles[0]).toMatchObject({ quoteVolume: null, baseVolume: { value: 210, unit: 'BTC', kind: 'base-asset' } })
  })

  it('完整代码区分同基础资产的永续与交割合约', async () => {
    const target = await upstream()
    target.state.extraContracts.push({ ...contract, symbol: 'BTCUSDT_261225' })
    const { service } = await mount(config(target.url))
    const perpetual = await service.candles(candleRequest, candleSignal())
    const delivery = await service.candles({ ...candleRequest, symbol: 'BTCUSDT_261225' }, candleSignal())
    expect(perpetual.contract.id).toBe('usdm:BTCUSDT')
    expect(delivery.contract.id).toBe('usdm:BTCUSDT_261225')
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(2)
  })

  it('禁用产品在任何行情请求前拒绝读取', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { markets: ['coinm'] }))
    const pending = service.candles(candleRequest, candleSignal())
    await expect(pending).rejects.toMatchObject({ code: 'disabled' })
    await expect(pending).rejects.toThrow('未启用')
    expect(target.state.requests).toEqual([])
  })

  it('未知完整代码返回 not-found，不能按 pair 或基础资产代替', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    await expect(service.candles({ ...candleRequest, symbol: 'BTC' }, candleSignal())).rejects.toMatchObject({ code: 'not-found' })
    expect(target.state.requests.some(path => path.includes('/klines'))).toBe(false)
  })

  it('首次来源不可用时返回 unavailable，不伪装成未知合约', async () => {
    const target = await upstream()
    target.state.fail.add('/fapi/v1/exchangeInfo')
    const { service } = await mount(config(target.url))
    await expect(service.candles(candleRequest, candleSignal())).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('失败后的已有合约仍可读取 K 线并携带 stale 来源状态', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { cacheTtlMs: 0 }))
    await service.snapshot()
    target.state.fail.add('/fapi/v1/exchangeInfo')
    expect((await service.candles(candleRequest, candleSignal())).source.status).toBe('stale')
  })

  it('K 线缓存命中后仍返回本次合约列表的 stale 来源状态及诊断', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { cacheTtlMs: 0, candleCacheTtlMs: 60000 }))
    const first = await service.candles(candleRequest, candleSignal())
    expect(first.source.status).toBe('ready')
    target.state.fail.add('/fapi/v1/exchangeInfo')
    const next = await service.candles(candleRequest, candleSignal())
    expect(next.source.status).toBe('stale')
    expect(next.source.error).toContain('HTTP 503')
    expect(next.candles).toBe(first.candles)
    expect(next.updatedAt).toBe(first.updatedAt)
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(1)
  })

  it('仅相同完整查询复用成功缓存，每个参数均区分结果', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    const first = await service.candles(candleRequest, candleSignal())
    expect(await service.candles(candleRequest, candleSignal())).toEqual(first)
    for (const request of [
      { ...candleRequest, product: 'coinm' as const }, { ...candleRequest, interval: '5m' as const },
      { ...candleRequest, limit: 99 }, { ...candleRequest, endTime: 1000 },
    ]) await service.candles(request, candleSignal())
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(5)
  })

  it('成功缓存到期时重新读取上游', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { candleCacheTtlMs: 10 }))
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const first = await service.candles(candleRequest, candleSignal())
      now.mockReturnValue(1009)
      expect((await service.candles(candleRequest, candleSignal())).candles).toBe(first.candles)
      now.mockReturnValue(1010)
      expect((await service.candles(candleRequest, candleSignal())).candles).not.toBe(first.candles)
      expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(2)
    } finally { now.mockRestore() }
  })

  it('缓存达到容量后淘汰最早完成的查询', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { candleCacheMaxEntries: 1 }))
    await service.candles(candleRequest, candleSignal())
    await service.candles({ ...candleRequest, interval: '5m' }, candleSignal())
    await service.candles(candleRequest, candleSignal())
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(3)
  })

  it('历史空数组可以作为成功结果缓存', async () => {
    const target = await upstream()
    target.state.candles = []
    const { service } = await mount(config(target.url))
    const first = await service.candles(candleRequest, candleSignal())
    expect(first.candles).toEqual([])
    expect(await service.candles(candleRequest, candleSignal())).toEqual(first)
  })

  it.each(['HTTP', 'JSON', '数据', '网络'])('K 线%s失败返回中文 unavailable，并且下一次立即重试', async (failure) => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    await service.snapshot()
    let attempts = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      attempts++
      if (attempts > 1) return realFetch(...args)
      if (failure === 'HTTP') return new Response(null, { status: 503 })
      if (failure === 'JSON') return new Response('{invalid')
      if (failure === '数据') return new Response('{}')
      throw new Error('连接中断')
    })
    const pending = service.candles(candleRequest, candleSignal())
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
    await expect(pending).rejects.toThrow('K 线')
    expect((await service.candles(candleRequest, candleSignal())).candles).toHaveLength(1)
    expect(attempts).toBe(2)
  })

  it('响应头已收到后的挂起正文也受完整请求时限约束', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { timeoutMs: 20 }))
    await service.snapshot()
    target.state.stallBody = true
    const pending = service.candles(candleRequest, candleSignal())
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
    await expect(pending).rejects.toThrow('超时')
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(0) })
  })

  it('单个消费者取消会传到 fetch，另一个同查询消费者继续完成', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    await service.snapshot()
    const realFetch = globalThis.fetch
    const controller = new AbortController()
    let attempts = 0
    let aborted = false
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      attempts++
      if (attempts > 1) return realFetch(...args)
      return new Promise<Response>((_resolve, reject) => {
        args[1]?.signal?.addEventListener('abort', () => {
          aborted = true
          const reason: unknown = args[1]?.signal?.reason
          reject(reason instanceof Error ? reason : new Error('消费者已取消'))
        }, { once: true })
      })
    })
    const canceled = service.candles(candleRequest, controller.signal).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(attempts).toBe(1) })
    const other = service.candles(candleRequest, candleSignal())
    controller.abort(new Error('消费者已取消'))
    expect(await canceled).toMatchObject({ message: '消费者已取消' })
    expect(aborted).toBe(true)
    expect((await other).candles).toHaveLength(1)
    expect(attempts).toBe(2)
  })

  it('已经取消的消费者不发送请求，即使存在成功缓存', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    await service.candles(candleRequest, candleSignal())
    const controller = new AbortController()
    controller.abort(new Error('已取消'))
    await expect(service.candles(candleRequest, controller.signal)).rejects.toThrow('已取消')
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(1)
  })

  it.each([new Error('等待合约列表时取消'), '外部取消原因'])('初次等待共享合约列表时取消只结束该消费者，其他消费者仍能继续（%s）', async (reason) => {
    const target = await upstream()
    const { service } = await mount(config(target.url))
    const realFetch = globalThis.fetch
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      if (!requestUrl(args[0]).includes('/klines')) await gate
      return realFetch(...args)
    })
    const controller = new AbortController()
    let settled = false
    const canceled = service.candles(candleRequest, controller.signal).catch((error: unknown) => { settled = true; return error })
    const other = service.candles(candleRequest, candleSignal())
    controller.abort(reason)
    await nextEventLoop()
    try { expect(settled).toBe(true) } finally {
      release()
      await Promise.allSettled([canceled, other])
    }
    expect(await canceled).toMatchObject({ message: reason instanceof Error ? reason.message : 'K 线消费者已取消' })
    expect((await other).candles).toHaveLength(1)
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(1)
  })

  it('零缓存时限的成功结果不会被后续查询复用', async () => {
    const target = await upstream()
    const { service } = await mount(config(target.url, { candleCacheTtlMs: 0 }))
    await service.candles(candleRequest, candleSignal())
    await service.candles(candleRequest, candleSignal())
    expect(target.state.requests.filter(path => path.includes('/klines'))).toHaveLength(2)
  })

  it('卸载取消全部 K 线请求并等待其完成，旧引用拒绝继续读取', async () => {
    const target = await upstream()
    const { fiber, service } = await mount(config(target.url))
    await service.snapshot()
    target.state.stallBody = true
    const pending = [service.candles(candleRequest, candleSignal()), service.candles({ ...candleRequest, product: 'coinm' }, candleSignal())]
      .map(operation => operation.catch((error: unknown) => error))
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(2) })
    await fiber.dispose()
    expect((await Promise.all(pending)).every(error => error instanceof Error)).toBe(true)
    await vi.waitFor(() => { expect(target.state.openBodies).toBe(0) })
    await expect(service.candles(candleRequest, candleSignal())).rejects.toThrow('已卸载')
  })

  it('卸载等待忽略 abort 的迟到 K 线响应，且拒绝发布结果', async () => {
    const target = await upstream()
    const { fiber, service } = await mount(config(target.url))
    await service.snapshot()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async () => {
      await gate
      return new Response(JSON.stringify(target.state.candles))
    })
    const pending = service.candles(candleRequest, candleSignal()).catch((error: unknown) => error)
    await nextEventLoop()
    let settled = false
    const disposal = fiber.dispose().then(() => { settled = true })
    await nextEventLoop()
    try { expect(settled).toBe(false) } finally { release() }
    await disposal
    expect(await pending).toBeInstanceOf(Error)
    expect(settled).toBe(true)
  })

  it('公共错误类型从服务入口导出', () => {
    expect(new CandleDataError('not-found', '合约不存在').code).toBe('not-found')
  })
})
