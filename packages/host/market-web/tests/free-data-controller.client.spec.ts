/** @vitest-environment jsdom */
/** 免费补充来源的真实窗口、串行游标、独立身份与取消。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketAggregateTrade, MarketAggregateTrades, MarketCandles, MarketCandle, MarketDepthHistory, MarketOptionChain, MarketSpotCandles } from '@deepseek-ai/dsh-host-market-binance'
import { FreeDataController } from '../src/web/free-data-controller.ts'
import type { FreeDataClient } from '../src/web/free-data-controller.ts'
import type { IndicatorInstance, IndicatorRuntimeConfig, IndicatorSupplementalFrame } from '../src/indicators/types.ts'
import { FreeDataRequestError } from '../src/web/free-data.ts'
import { calculateFreeTrades } from '../src/indicators/free-trades.ts'

const minute = 60_000
const hour = 60 * minute
const now = Date.UTC(2026, 9, 10, 12)
const resources = { maxTrades: 100_000, maxTradePages: 20, maxTradeWindowMs: 6 * hour, maxCells: 4000 }
const config: IndicatorRuntimeConfig = { maxCandles: 10_000, warmupCandles: 1000, maxRegions: 100, analytics: resources }
const style = { visible: true, colors: [], lineWidth: 1 as const }
const footprint = (bars = 8): IndicatorInstance => ({ ...style, kind: 'footprint', parameters: { bars, bins: 24 } })
const book: IndicatorInstance = { ...style, kind: 'orderbook-profile', parameters: { bins: 24, rangePercent: 2 } }
const spot: IndicatorInstance = { ...style, kind: 'spot-net-inflow', parameters: {} }
const option = (expiryRank = 1): IndicatorInstance => ({ ...style, kind: 'max-pain', parameters: { expiryRank } })
const peer = (peerSymbol = 'ETHUSDT'): IndicatorInstance => ({ ...style, kind: 'smt-divergence', parameters: { peerSymbol, left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } })
function bar(openTime: number, duration = minute): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 100, high: 120, low: 90, close: 110,
    volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 1100, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null }
}
function market(candles: readonly MarketCandle[] = Array.from({ length: 10 }, (_, i) => bar(now - (10 - i) * minute)), symbol = 'BTCUSDT', product: 'usdm' | 'coinm' = 'usdm', interval: MarketCandles['interval'] = '1m', baseAsset = 'BTC'): MarketCandles {
  return { product, symbol, interval, candles, updatedAt: now,
    contract: { id: `${product}:${symbol}` as MarketCandles['contract']['id'], product, symbol, pair: symbol, baseAsset, quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [], ticker: null },
    source: { product, name: '币安', status: 'ready', lastSuccessfulAt: now, error: null } }
}
function trade(id: number, time: number): MarketAggregateTrade {
  return { id: id as MarketAggregateTrade['id'], time, price: 100, quantity: 2, buyerMaker: false }
}
function trades(rows: readonly MarketAggregateTrade[] = [], symbol = 'BTCUSDT'): MarketAggregateTrades {
  return { product: 'usdm', symbol, baseAsset: 'BTC', quoteAsset: 'USDT', trades: rows, updatedAt: now }
}
const depth: MarketDepthHistory = { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', sampleIntervalMs: 5000, startedAt: now, snapshots: [], updatedAt: now }
const options: MarketOptionChain = { underlying: 'BTC', quoteAsset: 'USDT', expiryDate: now + hour, contracts: [], observedAt: now }
const spotData: MarketSpotCandles = { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', candles: [], updatedAt: now }
function clients() {
  return { aggregateTrades: vi.fn<FreeDataClient['aggregateTrades']>().mockResolvedValue(trades()),
    depth: vi.fn<FreeDataClient['depth']>().mockResolvedValue(depth), spotCandles: vi.fn<FreeDataClient['spotCandles']>().mockResolvedValue(spotData),
    optionChain: vi.fn<FreeDataClient['optionChain']>().mockResolvedValue(options), candles: vi.fn<FreeDataClient['candles']>().mockResolvedValue(market([], 'ETHUSDT')) }
}
let controller: FreeDataController | undefined
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { controller?.dispose(); controller = undefined; vi.restoreAllMocks(); vi.useRealTimers() })
function mount(client = clients(), resourcesConfig: IndicatorRuntimeConfig = config) {
  const frames: IndicatorSupplementalFrame[] = []
  controller = new FreeDataController(resourcesConfig, (frame) => { frames.push(frame) }, document, client)
  return { controller, client, frames, last: () => frames.at(-1)! }
}
async function flush() { await vi.advanceTimersByTimeAsync(0) }

describe('免费补充来源按需采集', () => {
  it('未启用或隐藏指标没有补充读取', async () => {
    const { controller, client, last } = mount()
    controller.update(market(), [{ ...footprint(), visible: false }], false)
    await flush()
    expect(Object.values(client).every(read => read.mock.calls.length === 0)).toBe(true)
    expect(last()).toEqual({})
  })
  it('逐笔四指标共用最近已闭合窗口，盘口五指标共享真实采样', async () => {
    const { controller, client, last } = mount()
    controller.update(market([...market().candles, bar(now)]), [footprint(), { ...style, kind: 'footprint-statistics', parameters: { bars: 3 } },
      { ...style, kind: 'swing-volume-profile', parameters: { bars: 5, bins: 24, left: 3, right: 3 } },
      { ...style, kind: 'tpo', parameters: { bars: 8, bins: 24, sessionMinutes: 30 } }, book,
      { ...style, kind: 'liquidity-heatmap', parameters: { bins: 24, rangePercent: 2 } },
      { ...style, kind: 'limit-order-heatmap', parameters: { bins: 24, rangePercent: 2 } },
      { ...style, kind: 'large-order-net-positions', parameters: { threshold: 100_000, rangePercent: 2 } },
      { ...style, kind: 'large-orders', parameters: { threshold: 100_000 } }], false)
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(1)
    expect(client.aggregateTrades.mock.calls[0]?.[0]).toEqual({ product: 'usdm', symbol: 'BTCUSDT', startTime: now - 8 * minute, endTime: now - 1 })
    expect(client.depth).toHaveBeenCalledTimes(1)
    expect(last()).toMatchObject({ trades: { status: 'ready', data: { requestedFrom: now - 8 * minute, requestedTo: now - 1, complete: true, limited: false } }, depth: { status: 'ready', data: depth } })
  })
  it('现货、期权及第二合约拥有各自真实身份且不改完整合约代码', async () => {
    const { controller, client, last } = mount()
    controller.update(market(), [spot, option(2), peer()], false)
    await flush()
    expect(client.spotCandles.mock.calls[0]?.[0]).toEqual({ symbol: 'BTCUSDT', interval: '1m', limit: 10, endTime: now - 1 })
    expect(client.optionChain.mock.calls[0]?.[0]).toEqual({ underlying: 'BTC', expiryRank: 2 })
    expect(client.candles.mock.calls[0]?.[0]).toEqual({ product: 'usdm', symbol: 'ETHUSDT', interval: '1m', limit: 76, endTime: now - 1 })
    expect(last()).toMatchObject({ spot: { status: 'ready', data: spotData }, options: { status: 'ready', data: options }, reference: { status: 'ready', data: { symbol: 'ETHUSDT' } } })
    controller.update(market(undefined, '1000PEPEUSDT', 'usdm', '1m', '1000PEPE'), [spot], false)
    await flush()
    expect(client.spotCandles.mock.calls.at(-1)?.[0].symbol).toBe('1000PEPEUSDT')
  })
  it('缺少显式资源配置和不支持产品明确不可用', async () => {
    const { controller, client, last } = mount(clients(), { maxCandles: 100, warmupCandles: 0, maxRegions: 5 })
    controller.update(market(), [footprint(), book, spot, option(), peer()], false)
    await flush()
    const frame = last()
    expect([frame.trades, frame.depth, frame.spot, frame.options, frame.reference].every(source => source?.status === 'unavailable')).toBe(true)
    expect(Object.values(client).every(read => read.mock.calls.length === 0)).toBe(true)
  })
  it('币本位逐笔、盘口和现货不请求；不支持期权标的不请求', async () => {
    const { controller, client, last } = mount()
    controller.update(market(undefined, 'DOGEUSD_PERP', 'coinm', '1m', 'DOGE'), [footprint(), book, spot, option()], false)
    await flush()
    const frame = last()
    expect([frame.trades, frame.depth, frame.spot, frame.options].every(source => source?.status === 'unavailable')).toBe(true)
    expect(Object.values(client).every(read => read.mock.calls.length === 0)).toBe(true)
  })
  it.each([1001, 1200, 1500])('现货窗口%d根补真实历史，严格服从HTTP每页500上限', async (count) => {
    const client = clients()
    const visible = Array.from({ length: count }, (_, i) => bar(now - (count - i) * minute))
    client.spotCandles.mockImplementation(async (request) => {
      if (request.limit > 500) throw new FreeDataRequestError(400)
      return { ...spotData, candles: visible.filter(candle => candle.openTime <= request.endTime!).slice(-request.limit) }
    })
    const { controller, last } = mount(client)
    controller.update(market(visible), [spot], false)
    await flush()
    expect(client.spotCandles.mock.calls.map(call => call[0])).toEqual([
      { symbol: 'BTCUSDT', interval: '1m', limit: 500, endTime: now - 1 },
      { symbol: 'BTCUSDT', interval: '1m', limit: 500, endTime: now - 500 * minute - 1 },
      { symbol: 'BTCUSDT', interval: '1m', limit: count - 1000, endTime: now - 1000 * minute - 1 },
    ])
    expect(last().spot?.data?.candles).toEqual(visible)
  })
  it.each([400, 404])('HTTP %i表示来源不可用而非伪造空结果', async (status) => {
    const client = clients()
    client.depth.mockRejectedValueOnce(new FreeDataRequestError(status))
    const { controller, last } = mount(client)
    controller.update(market(), [book], false)
    await flush()
    expect(last().depth).toMatchObject({ status: 'unavailable', data: null })
  })
  it('第二合约大窗口也服从HTTP500上限且保持独立产品与周期', async () => {
    const client = clients()
    const source = Array.from({ length: 1067 }, (_, i) => bar(now - (1067 - i) * minute))
    client.candles.mockImplementation(async (request) => {
      if (request.limit > 500) throw new FreeDataRequestError(400)
      return market(source.filter(candle => candle.openTime <= request.endTime!).slice(-request.limit), request.symbol, request.product, request.interval, 'ETH')
    })
    const { controller, last } = mount(client)
    controller.update(market(source.slice(66), 'BTCUSD_PERP', 'coinm'), [peer('ETHUSD_PERP')], false)
    await flush()
    expect(client.candles.mock.calls.map(call => call[0].limit)).toEqual([500, 500, 67])
    expect(client.candles.mock.calls[0]?.[0]).toMatchObject({ product: 'coinm', symbol: 'ETHUSD_PERP', interval: '1m' })
    expect(last().reference?.data?.candles).toEqual(source)
  })
  it('来源恢复后清除原不可用状态；完整窗口重复设置不重拉', async () => {
    const { controller, client, last } = mount()
    controller.update(market([]), [footprint()], false)
    expect(last().trades?.status).toBe('unavailable')
    const visible = market()
    controller.update(visible, [footprint()], false)
    await flush()
    expect(last().trades?.status).toBe('ready')
    controller.update(visible, [footprint()], false)
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(1)
    expect(last().trades?.generation).toBe(0)
  })
  it('空现货可重复读取，已有可信K线的空刷新保留旧值并标失败', async () => {
    const client = clients()
    const { controller, last } = mount(client)
    controller.update(market(), [spot], false)
    await flush()
    controller.update(market(), [spot], false)
    await flush()
    expect(last().spot?.status).toBe('ready')
    client.spotCandles.mockResolvedValueOnce({ ...spotData, candles: [bar(now - minute)] })
    controller.update(market([bar(now - minute)]), [spot], false)
    await flush()
    client.spotCandles.mockResolvedValueOnce(spotData)
    controller.update(market([bar(now - minute)]), [spot], false)
    await flush()
    expect(last().spot).toMatchObject({ status: 'error', data: { candles: [bar(now - minute)] } })
  })
  it('现货真实历史起点为空页即停，重复页不前进则标失败', async () => {
    const client = clients()
    client.spotCandles.mockResolvedValueOnce({ ...spotData, candles: [bar(now - minute)] }).mockResolvedValueOnce(spotData)
    const { controller, last } = mount(client)
    controller.update(market(), [spot], false)
    await flush()
    expect(last().spot).toMatchObject({ status: 'ready', data: { candles: [bar(now - minute)] } })
    client.spotCandles.mockResolvedValue({ ...spotData, candles: [bar(now - minute)] })
    controller.update(market(), [spot], true)
    await flush()
    expect(last().spot?.status).toBe('error')
    expect(last().spot?.error).toBeTruthy()
  })
})

describe('有界真实逐笔串行分页', () => {
  it('空时间段也按固定段末前进，单段跨度严格小于一小时', async () => {
    const { controller, client, last } = mount()
    controller.update(market([bar(now - 2 * hour, 2 * hour)], 'BTCUSDT', 'usdm', '2h'), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades.mock.calls.map(call => call[0])).toEqual([
      { product: 'usdm', symbol: 'BTCUSDT', startTime: now - 2 * hour, endTime: now - hour - 1 },
      { product: 'usdm', symbol: 'BTCUSDT', startTime: now - hour, endTime: now - 1 },
    ])
    expect(last().trades?.data).toMatchObject({ coveredFrom: now - 2 * hour, coveredTo: now - 1, complete: true })
  })
  it('满页末成交与终点同毫秒仍按最后ID加一继续且查询互斥', async () => {
    const client = clients()
    client.aggregateTrades.mockResolvedValueOnce(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - 1))))
      .mockResolvedValueOnce(trades([trade(1001, now - 1)]))
    const { controller, last } = mount(client)
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades.mock.calls[1]?.[0]).toEqual({ product: 'usdm', symbol: 'BTCUSDT', fromId: 1001 })
    expect(last().trades?.data).toMatchObject({ complete: true, limited: false, coveredTo: now - 1 })
    expect(last().trades?.data?.trades).toHaveLength(1001)
  })
  it('跨过窗口的fromId页过滤未来成交，下次增量不跳过被丢弃ID', async () => {
    const client = clients()
    client.aggregateTrades.mockResolvedValueOnce(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - 2))))
      .mockResolvedValueOnce(trades([trade(1001, now - 1), trade(1002, now + minute - 1)]))
      .mockResolvedValueOnce(trades([trade(1002, now + minute - 1)]))
    const { controller, last } = mount(client)
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(last().trades?.data?.trades.at(-1)?.id).toBe(1001)
    vi.setSystemTime(now + minute)
    controller.update(market([...market().candles, bar(now)]), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades.mock.calls[2]?.[0]).toEqual({ product: 'usdm', symbol: 'BTCUSDT', fromId: 1002 })
    expect(last().trades?.data?.trades).toEqual([trade(1002, now + minute - 1)])
  })
  it.each([{ maxTradePages: 1, maxTrades: 100_000 }, { maxTradePages: 20, maxTrades: 500 }])('达到页或量上限不得假装完整：$maxTradePages/$maxTrades', async (limits) => {
    const client = clients()
    client.aggregateTrades.mockResolvedValue(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - minute + i))))
    const { controller, last } = mount(client, { ...config, analytics: { ...resources, ...limits } })
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(1)
    expect(last().trades?.data).toMatchObject({ complete: false, limited: true, coveredFrom: now - minute })
    expect(last().trades?.data?.coveredTo).toBe(now - minute + Math.min(limits.maxTrades, 1000) - 2)
  })
  it.each([{ maxTradePages: 1, maxTrades: 100_000 }, { maxTradePages: 20, maxTrades: 500 }])
  ('截断毫秒内的成交不使较早基础柱冒充完整：$maxTradePages/$maxTrades', async (limits) => {
    const client = clients()
    const firstClose = now - minute - 1
    client.aggregateTrades.mockResolvedValue(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, firstClose))))
    const boundedConfig = { ...config, analytics: { ...resources, ...limits } }
    const { controller, last } = mount(client, boundedConfig)
    const visible = market([bar(now - 2 * minute), bar(now - minute)])
    const instance = footprint(2)
    controller.update(visible, [instance], false)
    await flush()
    expect(last().trades?.data).toMatchObject({ coveredTo: firstClose - 1, limited: true, complete: false })
    const result = calculateFreeTrades(instance, { market: visible, history: [], historyStatus: 'ready', historyError: null,
      sources: [], generation: 0, now, supplemental: last() }, boundedConfig)
    expect(result?.status).toBe('warming')
    expect(result?.heatmap?.cells ?? []).toEqual([])
  })
  it('达到本轮页数上限后下一轮从真实消费ID继续，不重拉窗口起点', async () => {
    const client = clients()
    client.aggregateTrades.mockResolvedValueOnce(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - minute + i))))
      .mockResolvedValueOnce(trades([trade(1001, now - 1)]))
    const { controller, last } = mount(client, { ...config, analytics: { ...resources, maxTradePages: 1 } })
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(last().trades?.data?.limited).toBe(true)
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(2)
    expect(client.aggregateTrades.mock.calls[1]?.[0]).toEqual({ product: 'usdm', symbol: 'BTCUSDT', fromId: 1001 })
    expect(last().trades?.data).toMatchObject({ complete: true, limited: false })
    expect(last().trades?.data?.trades).toHaveLength(1001)
  })
  it('满容量相同窗口不继续请求；fromId未前进明确失败', async () => {
    const client = clients()
    client.aggregateTrades.mockResolvedValue(trades(Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - minute + i))))
    const { controller, last } = mount(client, { ...config, analytics: { ...resources, maxTrades: 1000 } })
    controller.update(market(), [footprint(1)], false)
    await flush()
    controller.update(market(), [footprint(1)], false)
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(1)
    expect(last().trades?.data).toMatchObject({ limited: true, complete: false })
    controller.dispose()
    const second = mount(client)
    second.controller.update(market(), [footprint(1)], false)
    await flush()
    expect(second.last().trades?.status).toBe('error')
    expect(second.last().trades?.error).toBeTruthy()
  })
  it.each([false, true])('跨页或增量成交时间倒退明确失败：incremental=%s', async (incremental) => {
    const client = clients()
    client.aggregateTrades.mockResolvedValueOnce(trades(incremental ? [trade(1, now - 20_000)]
      : Array.from({ length: 1000 }, (_, i) => trade(i + 1, now - 20_000))))
      .mockResolvedValueOnce(trades([trade(incremental ? 2 : 1001, now - 30_000)]))
    const { controller, last } = mount(client)
    controller.update(market(), [footprint(1)], false)
    await flush()
    if (incremental) {
      vi.setSystemTime(now + minute)
      controller.update(market([...market().candles, bar(now)]), [footprint(1)], false)
      await flush()
    }
    expect(last().trades?.status).toBe('error')
    expect(last().trades?.error).toBeTruthy()
  })
  it.each([market([bar(now - 49 * hour)]), market([bar(now - 7 * hour, 7 * hour)], 'BTCUSDT', 'usdm', '8h'), market([bar(now)]), market([])])('不读取过期、超范围或尚未闭合窗口 %#', async (window) => {
    const { controller, client, last } = mount()
    controller.update(window, [footprint()], false)
    await flush()
    expect(client.aggregateTrades).not.toHaveBeenCalled()
    expect(last().trades?.status).toBe('unavailable')
    expect(last().trades?.error).toBeTruthy()
  })
})

describe('取消、切换与增量生命周期', () => {
  it('缺少window拒绝构造；未采集时后台切换无请求；卸载后update静默', async () => {
    const client = clients()
    expect(() => new FreeDataController(config, vi.fn(), document.implementation.createHTMLDocument(), client)).toThrow()
    const { controller, frames } = mount(client)
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('pageshow'))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    controller.update(market(), [book], false)
    expect(client.depth).not.toHaveBeenCalled()
    const count = frames.length
    controller.dispose()
    controller.update(market(), [book], false)
    await flush()
    expect(frames).toHaveLength(count)
  })
  it('移除盘口后忽略未尊重取消的晚成功，普通非Error失败也可显示', async () => {
    const client = clients()
    let resolve!: (value: MarketDepthHistory) => void
    client.depth.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const { controller, frames, last } = mount(client)
    controller.update(market(), [book], false)
    controller.update(market(), [], false)
    const count = frames.length
    resolve(depth)
    await flush()
    expect(frames).toHaveLength(count)
    client.depth.mockRejectedValueOnce('读取失败')
    controller.update(market(), [book], false)
    await flush()
    expect(last().depth).toMatchObject({ status: 'error', error: '读取失败' })
    client.depth.mockRejectedValueOnce(new FreeDataRequestError(503))
    controller.update(market(), [book], false)
    await flush()
    expect(last().depth?.status).toBe('error')
  })
  it.each([1, 2])('现货第%d页取消后迟到结果不发布', async (page) => {
    const client = clients()
    let resolve!: (value: MarketSpotCandles) => void
    if (page === 2) client.spotCandles.mockResolvedValueOnce({ ...spotData, candles: [bar(now - minute)] })
    client.spotCandles.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const { controller, frames } = mount(client)
    controller.update(market(), [spot], false)
    await flush()
    expect(client.spotCandles).toHaveBeenCalledTimes(page)
    window.dispatchEvent(new Event('pagehide'))
    const count = frames.length
    resolve(spotData)
    await flush()
    expect(frames).toHaveLength(count)
  })
  it('普通刷新保留在途批次，不反复取消慢请求，结束后补最新终点', async () => {
    const client = clients()
    let resolve!: (result: MarketAggregateTrades) => void
    client.aggregateTrades.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const { controller, frames, last } = mount(client)
    controller.update(market(), [footprint()], false)
    const signal = client.aggregateTrades.mock.calls[0]![1]
    vi.setSystemTime(now + minute)
    controller.update(market([...market().candles, bar(now)]), [footprint()], false)
    expect(signal.aborted).toBe(false)
    expect(client.aggregateTrades).toHaveBeenCalledTimes(1)
    resolve(trades([trade(1, now - 1)]))
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(2)
    expect(frames.some(frame => frame.trades?.data?.requestedTo === now - 1)).toBe(true)
    expect(last().trades?.data?.requestedTo).toBe(now + minute - 1)
  })
  it('隐藏取消全部请求，迟到成功静默，恢复重新读取', async () => {
    const client = clients()
    let resolve!: (result: MarketAggregateTrades) => void
    client.aggregateTrades.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const { controller, frames, last } = mount(client)
    controller.update(market(), [footprint()], false)
    const signal = client.aggregateTrades.mock.calls[0]![1]
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    const count = frames.length
    expect(signal.aborted).toBe(true)
    resolve(trades([trade(1, now - 1)]))
    await flush()
    expect(frames).toHaveLength(count)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(client.aggregateTrades).toHaveBeenCalledTimes(2)
    expect(last().trades?.status).toBe('ready')
  })
  it('参数与合约切换独立重建代次；移除后晚结果不重新挂回', async () => {
    const client = clients()
    const { controller, last } = mount(client)
    controller.update(market(), [footprint(), book], false)
    await flush()
    controller.update(market(), [footprint(3), book], false)
    await flush()
    expect(last().trades?.generation).toBe(1)
    expect(last().depth?.generation).toBe(0)
    controller.update(market(undefined, 'ETHUSDT', 'usdm', '1m', 'ETH'), [footprint(3)], false)
    await flush()
    expect(last().trades?.generation).toBe(2)
    expect(last().depth).toBeUndefined()
    controller.update(market(), [], false)
    expect(last()).toEqual({})
  })
  it('已成功数据遇失败保留可信数据并标error，卸载后迟到失败静默', async () => {
    const client = clients()
    const { controller, frames, last } = mount(client)
    controller.update(market(), [book], false)
    await flush()
    client.depth.mockRejectedValueOnce(new Error('连接失败'))
    controller.update(market(), [book], false)
    await flush()
    expect(last().depth).toMatchObject({ status: 'error', data: depth, error: '连接失败' })
    let reject!: (error: Error) => void
    client.depth.mockImplementationOnce(() => new Promise((_resolve, failed) => { reject = failed }))
    controller.update(market(), [book], false)
    const count = frames.length
    controller.dispose()
    reject(new Error('迟到失败'))
    await flush()
    expect(frames).toHaveLength(count)
    expect(client.depth.mock.calls.at(-1)?.[1].aborted).toBe(true)
  })
})
