/** 免费行情查询经真实Loader和HTTP保留单位、错误和取消。 */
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
import { AggregateTradesDataError, CandleDataError, DepthDataError } from '@deepseek-ai/dsh-host-market-binance'
import * as MarketWeb from '../src/index.ts'
import { parseAggregateTradeQuery, parseDepthQuery, parseOptionChainQuery, parseSpotCandleQuery } from '../src/free-data-http.ts'

let directory: string | undefined
let context: Context | undefined
let failure: unknown
let pendingRead: ((signal: AbortSignal) => Promise<object>) | undefined
const calls: { kind: string; query: object; signal: AbortSignal }[] = []
const responseBody = { source: '公开来源', quantity: 2 }

class FixtureMarket extends Service {
  constructor(ctx: Context) { super(ctx, 'tradingMarket') }
  async read(kind: string, query: object, signal: AbortSignal): Promise<object> {
    calls.push({ kind, query, signal })
    if (failure !== undefined) throw failure
    return pendingRead === undefined ? responseBody : pendingRead(signal)
  }
  depth(query: object, signal: AbortSignal): Promise<object> { return this.read('depth', query, signal) }
  aggregateTrades(query: object, signal: AbortSignal): Promise<object> { return this.read('aggregate-trades', query, signal) }
  spotCandles(query: object, signal: AbortSignal): Promise<object> { return this.read('spot-candles', query, signal) }
  optionChain(query: object, signal: AbortSignal): Promise<object> { return this.read('option-chain', query, signal) }
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  calls.length = 0
  failure = undefined
  pendingRead = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

async function load(): Promise<Context> {
  directory = await mkdtemp(join(tmpdir(), 'dsh-market-free-http-'))
  const config = join(directory, 'cordis.yml')
  await writeFile(config, [
    "- name: 'cordis:market-provider'", "- name: 'cordis:market-http'", '  config:', "    host: '127.0.0.1'", '    port: 0',
    '- id: market-web', "  name: 'cordis:market-web'", '  config:', "    title: '合约行情'", '    refreshIntervalMs: 5000',
    '    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80',
    '    maxMarketTrades: 100000', '    maxTradePages: 20', '    maxTradeWindowMs: 21600000', '    maxIndicatorCells: 4000', '',
  ].join('\n'))
  context = new Context()
  context.baseUrl = pathToFileURL(directory).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['market-provider'] = FixtureMarket
  context.loader.builtins['market-http'] = HttpServer
  context.loader.builtins['market-web'] = MarketWeb
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await context.loader.await()
  return context
}

function endpoint(loaded: Context, path: string, query: string): string {
  return `http://127.0.0.1:${String(loaded.webServer.port)}/api/market/${path}?${query}`
}

const routes = [
  ['depth', 'product=usdm&symbol=BTCUSDT', { product: 'usdm', symbol: 'BTCUSDT' }],
  ['aggregate-trades', 'product=usdm&symbol=BTCUSDT&fromId=0', { product: 'usdm', symbol: 'BTCUSDT', fromId: 0 }],
  ['spot-candles', 'symbol=BTCUSDT&interval=1M&limit=1&endTime=0', { symbol: 'BTCUSDT', interval: '1M', limit: 1, endTime: 0 }],
  ['option-chain', 'underlying=BTC&expiryRank=1', { underlying: 'BTC', expiryRank: 1 }],
] as const

describe('免费行情真实Loader HTTP', () => {
  it.each(routes)('%s的GET和HEAD读取同一公开服务，POST不读取', async (path, query, request) => {
    const loaded = await load()
    const url = endpoint(loaded, path, query)
    const response = await fetch(url)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await response.json()).toEqual(responseBody)
    expect(calls[0]).toMatchObject({ kind: path, query: request })
    expect(calls[0]?.signal.aborted).toBe(false)
    const head = await fetch(url, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await fetch(url, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
    expect(calls).toHaveLength(2)
  })

  it.each([
    [new CandleDataError('disabled', '产品已禁用。'), 400],
    [new CandleDataError('not-found', '标的不存在。'), 404],
    [new CandleDataError('unavailable', '来源缺失。'), 503],
    [new DepthDataError('unsupported', '币本位盘口暂不支持。'), 400],
    [new DepthDataError('unavailable', '盘口缺失。'), 503],
    [new AggregateTradesDataError('unsupported', '成交来源暂不支持。'), 400],
    [new AggregateTradesDataError('unavailable', '成交缺失。'), 503],
  ] as const)('来源错误保留中文原因和HTTP状态%d', async (error, status) => {
    const loaded = await load()
    failure = error
    const response = await fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: error.message })
  })

  it.each([new Error('内部故障'), '非Error内部故障'])('未知错误返回中文503并隐藏内部详情', async (error) => {
    const loaded = await load()
    failure = error
    const response = await fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: '公开行情暂时无法读取，请稍后重试。' })
  })

  it('HEAD参数错误及来源错误不发送正文', async () => {
    const loaded = await load()
    expect(await (await fetch(endpoint(loaded, 'depth', ''), { method: 'HEAD' })).text()).toBe('')
    failure = new DepthDataError('unavailable', '盘口缺失。')
    const response = await fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'), { method: 'HEAD' })
    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
  })

  it.each(['resolve', 'reject'] as const)('客户端断开取消所有公开来源并忽略迟到%s', async (settlement) => {
    const loaded = await load()
    pendingRead = signal => new Promise((resolve, reject) => { signal.addEventListener('abort', () => {
      if (settlement === 'resolve') resolve(responseBody)
      else reject(new Error('读取已取消。'))
    }, { once: true }) })
    const client = httpRequest(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'))
    client.on('error', () => { /* 主动断开产生本地ECONNRESET。 */ })
    client.end()
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    client.destroy()
    await vi.waitFor(() => { expect(calls[0]?.signal.aborted).toBe(true) })
  })

  it.each(['resolve', 'reject'] as const)('卸载取消待完成%s并释放四条注册', async (settlement) => {
    const loaded = await load()
    pendingRead = signal => new Promise((resolve, reject) => { signal.addEventListener('abort', () => {
      if (settlement === 'resolve') resolve(responseBody)
      else reject(new Error('读取已取消。'))
    }, { once: true }) })
    const response = fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'))
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    await entry?.fiber?.dispose()
    expect(calls[0]?.signal.aborted).toBe(true)
    expect((await response).status).toBe(503)
    for (const [path, query] of routes) expect((await fetch(endpoint(loaded, path, query))).status).toBe(404)
  })

  it('卸载必须等待已取消来源实际收尾，不能只发出abort便完成', async () => {
    const loaded = await load()
    let release: (() => void) | undefined
    pendingRead = () => new Promise((resolve) => { release = () => { resolve(responseBody) } })
    const response = fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT'))
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    let disposed = false
    const disposal = entry?.fiber?.dispose().then(() => { disposed = true })
    await vi.waitFor(() => { expect(calls[0]?.signal.aborted).toBe(true) })
    expect(disposed).toBe(false)
    release?.()
    await disposal
    expect(disposed).toBe(true)
    expect((await response).status).toBe(503)
  })
})

describe('免费行情严格查询参数', () => {
  const parsers = [parseDepthQuery, parseAggregateTradeQuery, parseSpotCandleQuery, parseOptionChainQuery]
  it.each(parsers)('拒绝缺少参数、重复参数和未知参数', (parse) => {
    expect(() => parse(new URLSearchParams())).toThrow()
    expect(() => parse(new URLSearchParams('unknown=1'))).toThrow('不支持')
    expect(() => parse(new URLSearchParams(parse === parseOptionChainQuery ? 'underlying=BTC&underlying=ETH' : 'symbol=BTCUSDT&symbol=ETHUSDT'))).toThrow('不能重复')
  })
  it.each(['', 'spot', 'USDM'])('拒绝无效产品%s', (product) => {
    expect(() => parseDepthQuery(new URLSearchParams({ product, symbol: 'BTCUSDT' }))).toThrow()
  })
  it.each(['', 'a', 'BTC-USDT', 'A'.repeat(81), 'BTCUSDT\n'])('拒绝无效完整symbol%s', (symbol) => {
    expect(() => parseDepthQuery(new URLSearchParams({ product: 'usdm', symbol }))).toThrow()
  })
  it('保留币本位身份交由来源明确拒绝，成交可省略时间或用完整范围', () => {
    expect(parseDepthQuery(new URLSearchParams(`product=coinm&symbol=${'A'.repeat(80)}`))).toEqual({ product: 'coinm', symbol: 'A'.repeat(80) })
    expect(parseAggregateTradeQuery(new URLSearchParams('product=usdm&symbol=BTCUSDT'))).toEqual({ product: 'usdm', symbol: 'BTCUSDT' })
    expect(parseAggregateTradeQuery(new URLSearchParams('product=usdm&symbol=BTCUSDT&startTime=0&endTime=3599999'))).toEqual({ product: 'usdm', symbol: 'BTCUSDT', startTime: 0, endTime: 3599999 })
  })
  it.each(['startTime=0', 'endTime=1', 'startTime=2&endTime=1', 'startTime=0&endTime=3600000',
    'fromId=0&startTime=0&endTime=1', 'fromId=', 'fromId=-1', 'fromId=1.5', 'fromId=Infinity',
    'fromId=9007199254740992', 'fromId=1e3', 'fromId=1%0A', 'startTime=&endTime=1',
  ])('拒绝无效成交查询%s', (query) => {
    expect(() => parseAggregateTradeQuery(new URLSearchParams(`product=usdm&symbol=BTCUSDT&${query}`))).toThrow()
  })
  it('现货默认周期和上限，期权支持两个基础标的及编号边界', () => {
    expect(parseSpotCandleQuery(new URLSearchParams('symbol=BTCUSDT'))).toEqual({ symbol: 'BTCUSDT', interval: '15m', limit: 500 })
    expect(parseOptionChainQuery(new URLSearchParams('underlying=ETH&expiryRank=5'))).toEqual({ underlying: 'ETH', expiryRank: 5 })
  })
  it.each(['underlying=BTC', 'underlying=ETH&expiryRank=0', 'underlying=ETH&expiryRank=6', 'underlying=DOGE&expiryRank=1'])('拒绝无效期权%s', (query) => {
    expect(() => parseOptionChainQuery(new URLSearchParams(query))).toThrow()
  })
  it('HTTP无效查询在读取来源之前返回中文400', async () => {
    const loaded = await load()
    const response = await fetch(endpoint(loaded, 'depth', 'product=usdm&symbol=BTCUSDT&extra=1'))
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('不支持')
    expect(calls).toHaveLength(0)
  })
})
