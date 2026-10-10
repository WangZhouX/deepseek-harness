/** 真实 Loader 和 HTTP 组合验证 K 线查询、中文失败及取消生命周期。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import { CandleDataError, type CandleRequest, type MarketCandles, type MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import * as MarketWeb from '../src/index.ts'
import { parseCandleQuery } from '../src/candles-http.ts'

let root: string | undefined
let context: Context | undefined
const calls: { query: CandleRequest; signal: AbortSignal }[] = []
const contract: MarketCandles['contract'] = {
  id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null,
}
const candles: MarketCandles = {
  product: 'usdm', symbol: 'BTCUSDT', interval: '15m', contract,
  source: { product: 'usdm', name: '币安 USDⓈ-M 合约', status: 'ready', lastSuccessfulAt: 123, error: null },
  candles: [{ openTime: 0, closeTime: 899_999, open: 10, high: 12, low: 9, close: 11,
    volume: { value: 2, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 22, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null }],
  updatedAt: 123,
}
let readCandles: (query: CandleRequest, signal: AbortSignal) => Promise<MarketCandles> = async () => candles

class FixtureMarket extends Service {
  constructor(ctx: Context) { super(ctx, 'tradingMarket') }
  async snapshot(): Promise<MarketSnapshot> { return { contracts: [contract], sources: [candles.source], updatedAt: 123 } }
  async candles(query: CandleRequest, signal: AbortSignal): Promise<MarketCandles> {
    calls.push({ query, signal })
    return readCandles(query, signal)
  }
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  calls.length = 0
  readCandles = async () => candles
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function load(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-market-candles-http-'))
  const config = join(root, 'cordis.yml')
  await writeFile(config, [
    "- name: 'cordis:market-provider'", "- name: 'cordis:market-http'", '  config:', "    host: '127.0.0.1'", '    port: 0',
    '- id: market-web', "  name: 'cordis:market-web'", '  config:', "    title: '合约行情'", '    refreshIntervalMs: 5000',
    '    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80',
    '    maxMarketTrades: 100000', '    maxTradePages: 20', '    maxTradeWindowMs: 21600000', '    maxIndicatorCells: 4000', '',
  ].join('\n'))
  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['market-provider'] = FixtureMarket
  context.loader.builtins['market-http'] = HttpServer
  context.loader.builtins['market-web'] = MarketWeb
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await context.loader.await()
  return context
}

function endpoint(loaded: Context, query = 'product=usdm&symbol=BTCUSDT'): string {
  return `http://127.0.0.1:${String(loaded.webServer.port)}/api/market/candles?${query}`
}

describe('K 线真实 Loader HTTP 组合', () => {
  it('GET 保留合约与成交量单位，查询默认周期15m和最多500根，完成后不取消来源', async () => {
    const loaded = await load()
    const response = await fetch(endpoint(loaded))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await response.json()).toEqual(candles)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.query).toEqual({ product: 'usdm', symbol: 'BTCUSDT', interval: '15m', limit: 500 })
    expect(calls[0]?.signal.aborted).toBe(false)
  })

  it('HEAD 无响应体，其他方法返回405且不读取来源', async () => {
    const loaded = await load()
    const response = await fetch(endpoint(loaded, 'product=coinm&symbol=BTCUSD_261225&interval=1M&limit=1&endTime=0'), { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('')
    expect(calls[0]?.query).toEqual({ product: 'coinm', symbol: 'BTCUSD_261225', interval: '1M', limit: 1, endTime: 0 })
    const post = await fetch(endpoint(loaded), { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
    expect(post.headers.get('cache-control')).toBe('no-store')
    expect(await post.text()).toBe('')
    expect(calls).toHaveLength(1)
  })

  it('HEAD 参数错误和来源错误也没有响应体', async () => {
    const loaded = await load()
    const invalid = await fetch(endpoint(loaded, ''), { method: 'HEAD' })
    expect(invalid.status).toBe(400)
    expect(await invalid.text()).toBe('')
    expect(calls).toHaveLength(0)
    readCandles = async () => { throw new CandleDataError('not-found', '合约不存在。') }
    const missing = await fetch(endpoint(loaded), { method: 'HEAD' })
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe('')
  })

  it.each([
    '', 'product=usdm', 'symbol=BTCUSDT', 'product=spot&symbol=BTCUSDT', 'product=&symbol=BTCUSDT',
    'product=usdm&symbol=', 'product=usdm&symbol=btcusdt', 'product=usdm&symbol=BTC-USDT',
    `product=usdm&symbol=${'A'.repeat(81)}`,
    'product=usdm&symbol=BTCUSDT&interval=', 'product=usdm&symbol=BTCUSDT&interval=2m',
    'product=usdm&symbol=BTCUSDT&limit=', 'product=usdm&symbol=BTCUSDT&limit=0',
    'product=usdm&symbol=BTCUSDT&limit=501', 'product=usdm&symbol=BTCUSDT&limit=1.5',
    'product=usdm&symbol=BTCUSDT&limit=Infinity', 'product=usdm&symbol=BTCUSDT&limit=1e2',
    'product=usdm&symbol=BTCUSDT&endTime=', 'product=usdm&symbol=BTCUSDT&endTime=-1',
    'product=usdm&symbol=BTCUSDT&endTime=1.5', 'product=usdm&symbol=BTCUSDT&endTime=Infinity',
    'product=usdm&symbol=BTCUSDT&endTime=9007199254740992', 'product=usdm&symbol=BTCUSDT&endTime=1e3',
    'product=usdm&symbol=BTCUSDT%0A', 'product=usdm&symbol=BTCUSDT&limit=1%0A',
    'product=usdm&symbol=BTCUSDT&endTime=0%0A',
    'product=usdm&symbol=BTCUSDT&unknown=1',
    ...['product', 'symbol', 'interval', 'limit', 'endTime'].map(name => `product=usdm&symbol=BTCUSDT&${name}=1&${name}=2`),
  ])('未知、重复和无效查询读取前返回中文400：%s', async (query) => {
    const loaded = await load()
    const response = await fetch(endpoint(loaded, query))
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toContain('"error":"K线查询参数')
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['disabled', 400], ['not-found', 404], ['unavailable', 503],
  ] as const)('来源%s错误返回%d和中文原因', async (code, status) => {
    const loaded = await load()
    readCandles = async () => { throw new CandleDataError(code, 'K线来源无法读取。') }
    const response = await fetch(endpoint(loaded))
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'K线来源无法读取。' })
  })

  it.each([new Error('内部错误'), '内部非Error拒绝'])('未知来源拒绝返回中文503并隐藏内部信息：%s', async (failure) => {
    const loaded = await load()
    readCandles = async () => { throw failure }
    const response = await fetch(endpoint(loaded))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'K线暂时无法读取，请稍后重试。' })
  })

  it.each(['resolve', 'reject'] as const)('客户端断开取消来源，取消后%s不发送响应', async (settlement) => {
    const loaded = await load()
    let finish: (() => void) | undefined
    const settled = new Promise<void>((resolve) => { finish = resolve })
    readCandles = (_query, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        if (settlement === 'resolve') resolve(candles)
        else reject(new Error('来源读取已取消。'))
        finish?.()
      }, { once: true })
    })
    const client = httpRequest(endpoint(loaded))
    client.on('error', () => { /* 客户端主动销毁请求会产生本地 ECONNRESET。 */ })
    client.end()
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    const signal = calls[0]?.signal
    client.destroy()
    await settled
    expect(signal?.aborted).toBe(true)
  })

  it.each(['resolve', 'reject'] as const)('插件卸载取消读取，来源%s后等候收尾并释放路由注册', async (settlement) => {
    const loaded = await load()
    readCandles = (_query, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        if (settlement === 'resolve') resolve(candles)
        else reject(new Error('来源读取已取消。'))
      }, { once: true })
    })
    const response = fetch(endpoint(loaded))
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber).toBeDefined()
    await entry?.fiber?.dispose()
    expect(calls[0]?.signal.aborted).toBe(true)
    expect((await response).status).toBe(503)
    expect((await fetch(endpoint(loaded))).status).toBe(404)
    const remove = loaded.webServer.register({ kind: 'exact', path: '/api/market/candles', handler: (_req, res) => { res.end('替换后的K线路由') } })
    expect(await (await fetch(endpoint(loaded))).text()).toBe('替换后的K线路由')
    remove()
  })
})

describe('K 线查询解析', () => {
  it.each(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'])(
    '接受币安原生周期%s', (interval) => {
      expect(parseCandleQuery(new URLSearchParams(`product=usdm&symbol=BTCUSDT&interval=${interval}`)))
        .toEqual({ product: 'usdm', symbol: 'BTCUSDT', interval, limit: 500 })
    },
  )

  it('接受80位symbol和最大安全整数结束时间', () => {
    expect(parseCandleQuery(new URLSearchParams(`product=coinm&symbol=${'A'.repeat(80)}&endTime=9007199254740991`)))
      .toEqual({ product: 'coinm', symbol: 'A'.repeat(80), interval: '15m', limit: 500, endTime: Number.MAX_SAFE_INTEGER })
  })
})
