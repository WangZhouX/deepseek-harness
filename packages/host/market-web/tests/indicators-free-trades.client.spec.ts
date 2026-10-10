/** 真实聚合成交的完整覆盖、单位守恒和UTC访问计数。 */
import { describe, expect, it } from 'vitest'
import type { MarketAggregateTrade, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateFreeTrades } from '../src/indicators/free-trades.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig, IndicatorTradeWindow } from '../src/indicators/types.ts'

const minute = 60_000
const style = { visible: true, colors: ['#123456', '#234567', '#345678'], lineWidth: 1 as const }
const footprint: IndicatorInstance = { ...style, kind: 'footprint', parameters: { bars: 2, bins: 2 } }
const statistics: IndicatorInstance = { ...style, kind: 'footprint-statistics', parameters: { bars: 2 } }
const swing: IndicatorInstance = { ...style, kind: 'swing-volume-profile', parameters: { bars: 3, bins: 2, left: 1, right: 1 } }
const tpo: IndicatorInstance = { ...style, kind: 'tpo', parameters: { bars: 2, bins: 2, sessionMinutes: 1 } }
const config: IndicatorRuntimeConfig = { maxCandles: 1000, warmupCandles: 200, maxRegions: 80,
  analytics: { maxTrades: 100, maxTradePages: 10, maxTradeWindowMs: 24 * 60 * minute, maxCells: 100 } }
function bar(index: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: 10, high: 12, low: 9, close: 11,
    volume: { value: 0, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null, ...fields }
}
function trade(id: number, time: number, price: number, quantity: number, buyerMaker = false): MarketAggregateTrade {
  return { id: id as MarketAggregateTrade['id'], time, price, quantity, buyerMaker }
}
function input(candles: readonly MarketCandle[], trades: readonly MarketAggregateTrade[],
  extra: Partial<IndicatorTradeWindow> = {}): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  const data: IndicatorTradeWindow = { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', trades,
    requestedFrom: 0, requestedTo: 3 * minute - 1, coveredFrom: 0, coveredTo: 3 * minute - 1, complete: true, limited: false, ...extra }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 3 * minute, error: null }, candles, updatedAt: 3 * minute },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: 3 * minute, generation: 0,
  supplemental: { trades: { status: 'ready', data, error: null, generation: 0 } } }
}
function example(): IndicatorFrame {
  return input([bar(0), bar(1)], [trade(1, 0, 10, 2), trade(2, minute - 1, 11, 3, true),
    trade(3, minute, 12, 5), trade(4, 2 * minute - 1, 10, 7, true)])
}

describe('免费真实成交计算', () => {
  it('只处理四类指标，拒绝币本位、缺少资源与超过采集上限', () => {
    const frame = example()
    expect(calculateFreeTrades({ ...style, kind: 'volume', parameters: {} }, frame, config)).toBeNull()
    expect(calculateFreeTrades(footprint, { ...frame, market: { ...frame.market, product: 'coinm' } }, config))
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-product' })
    expect(calculateFreeTrades(footprint, frame, { maxCandles: 1000, warmupCandles: 200, maxRegions: 80 }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(calculateFreeTrades(footprint, frame, { ...config, analytics: { ...config.analytics!, maxTrades: 3 } }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(calculateFreeTrades(footprint, frame, { ...config, analytics: { ...config.analytics!, maxTradeWindowMs: minute } }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
  })

  it('未接来源、失败或资源不可用不输出伪造0统计；旧可信数据可带状态保留', () => {
    const frame = example()
    expect(calculateFreeTrades(statistics, { ...frame, supplemental: {} }, config)).toMatchObject({ status: 'loading', reason: 'source-pending', series: [] })
    for (const status of ['loading', 'error', 'unavailable'] as const) {
      const source = { status, data: null, error: '采集中断', generation: 0 }
      expect(calculateFreeTrades(statistics, { ...frame, supplemental: { trades: source } }, config))
        .toMatchObject({ status, series: [] })
    }
    const old = frame.supplemental!.trades!
    const retained = calculateFreeTrades(statistics, { ...frame, supplemental: { trades: { ...old, status: 'error' } } }, config)!
    expect(retained).toMatchObject({ status: 'error', reason: 'source-error' })
    expect(retained.series[0]!.points.map(point => point.value)).toEqual([2, 5])
  })

  it('足迹按成交价分桶：边界只计一次、m=false为买，qty不乘价格且总量守恒', () => {
    const result = calculateFreeTrades(footprint, example(), config)!
    expect(result).toMatchObject({ status: 'ready', reason: null, unit: 'USDT', heatmap: { mode: 'footprint', unit: 'BTC' } })
    expect(result.heatmap!.cells).toEqual([
      { from: 0, to: minute, lower: 10, upper: 10.5, buy: 2, sell: 0, value: 2, colorIndex: 0, confirmedAt: minute },
      { from: 0, to: minute, lower: 10.5, upper: 11, buy: 0, sell: 3, value: 3, colorIndex: 1, confirmedAt: minute },
      { from: minute, to: 2 * minute, lower: 10, upper: 11, buy: 0, sell: 7, value: 7, colorIndex: 1, confirmedAt: 2 * minute },
      { from: minute, to: 2 * minute, lower: 11, upper: 12, buy: 5, sell: 0, value: 5, colorIndex: 0, confirmedAt: 2 * minute },
    ])
    expect(result.heatmap!.cells.reduce((sum, cell) => sum + cell.value, 0)).toBe(17)
    expect(result.heatmap!.cells.reduce((sum, cell) => sum + cell.buy - cell.sell, 0)).toBe(-3)
  })

  it('后续已闭合根的成交新极值不能重分历史足迹的价格档', () => {
    const first = input([bar(0)], [trade(1, 0, 10, 2), trade(2, minute - 1, 11, 3, true)])
    const prior = calculateFreeTrades({ ...footprint, parameters: { bars: 1, bins: 2 } }, first, config)!
    const extended = calculateFreeTrades(footprint, example(), config)!
    expect(extended.heatmap!.cells.filter(cell => cell.from === 0)).toEqual(prior.heatmap!.cells)
  })

  it('统计按闭合bar输出真实买卖和Delta，当前根与未来成交不会混入历史', () => {
    const frame = example()
    const current = bar(2)
    const trades = [...frame.supplemental!.trades!.data!.trades, trade(5, 2 * minute + 1, 100, 100), trade(6, 4 * minute, 200, 200)]
    const actual = input([...frame.market.candles, current], trades)
    const result = calculateFreeTrades(statistics, { ...actual, now: 2 * minute + 10 }, config)!
    expect(result.unit).toBe('BTC')
    expect(result.series.map(series => [series.key, series.colorIndex, series.negativeColorIndex, series.points.map(point => point.value)]))
      .toEqual([['buy-volume', 0, undefined, [2, 5]], ['sell-volume', 1, undefined, [3, 7]], ['delta', 2, 1, [-1, -2]]])
    expect(result.series[0]!.points.map(point => point.confirmedAt)).toEqual([minute, 2 * minute])
  })

  it('覆盖仅差1ms也不能冒充完整bar，保留完整根并以warming说明整体缺失', () => {
    const frame = example()
    const data = { ...frame.supplemental!.trades!.data!, coveredTo: 2 * minute - 2, complete: false, limited: true }
    const partial = { ...frame, supplemental: { trades: { ...frame.supplemental!.trades!, data } } }
    const result = calculateFreeTrades(statistics, partial, config)!
    expect(result).toMatchObject({ status: 'warming', reason: 'trade-coverage-incomplete' })
    expect(result.series[0]!.points.map(point => point.value)).toEqual([2])
    const noFull = { ...partial, supplemental: { trades: { ...partial.supplemental.trades, data: { ...data, coveredFrom: 1 } } } }
    expect(calculateFreeTrades(statistics, noFull, config)).toMatchObject({ status: 'warming', reason: 'trade-coverage-incomplete', series: [] })
  })

  it('空但完整成交窗口允许真实0统计，空的不完整来源保持留白', () => {
    const empty = input([bar(0), bar(1)], [])
    expect(calculateFreeTrades(statistics, empty, config)!.series.map(series => series.points.map(point => point.value)))
      .toEqual([[0, 0], [0, 0], [0, 0]])
    const unavailable = input([bar(0), bar(1)], [], { coveredTo: -1, complete: false })
    expect(calculateFreeTrades(statistics, unavailable, config)!.series).toEqual([])
    expect(calculateFreeTrades(footprint, empty, config)!.heatmap!.cells).toEqual([])
  })

  it('单一成交价采用一档真实零宽价格，单元上限不足不截掉量后声称守恒', () => {
    const flat = input([bar(0), bar(1)], [trade(1, 10, 10, 2), trade(2, minute + 10, 10, 3, true)])
    expect(calculateFreeTrades(footprint, flat, config)!.heatmap!.cells.map(cell => [cell.lower, cell.upper, cell.value]))
      .toEqual([[10, 10, 2], [10, 10, 3]])
    const limited = calculateFreeTrades(footprint, example(), { ...config, analytics: { ...config.analytics!, maxCells: 3 } })!
    expect(limited).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(limited.heatmap).toBeUndefined()
  })

  it('波段从最新严格右确认pivot原柱开始，用实际闭合candles做OLS并保留最终可知时刻', () => {
    const candles = [bar(0, { high: 11, close: 10 }), bar(1, { high: 15, low: 10, close: 14 }), bar(2, { high: 14, low: 11, close: 12 })]
    const frame = input(candles, [trade(1, 10, 10, 999), trade(2, minute + 10, 10, 2), trade(3, 2 * minute + 10, 12, 3, true)])
    const result = calculateFreeTrades(swing, frame, config)!
    expect(result).toMatchObject({ status: 'ready', anchorTime: minute,
      profile: { kind: 'volume', from: minute, to: 3 * minute, observedAt: 3 * minute, unit: 'BTC' } })
    expect(result.profile!.levels.reduce((sum, level) => sum + level.value, 0)).toBe(5)
    expect(result.profile!.levels.map(level => level.colorIndex)).toEqual([0, 2])
    expect(result.series.find(series => series.key === 'regression')!.points).toEqual([
      { openTime: minute, value: 14, confirmedAt: 3 * minute }, { openTime: 2 * minute, value: 12, confirmedAt: 3 * minute },
    ])
    expect(result.summaries!.find(summary => summary.key === 'poc')!.value).toBe(11.5)
    expect(calculateFreeTrades(swing, { ...frame, now: 3 * minute - 1 }, config))
      .toMatchObject({ status: 'warming', reason: 'swing-anchor-incomplete' })
  })

  it('波段没有已确认锚、等高平台或pivot之后断档时留白', () => {
    const flat = input([bar(0), bar(1), bar(2)], [trade(1, 1, 10, 1)])
    expect(calculateFreeTrades(swing, flat, config)).toMatchObject({ status: 'warming', reason: 'swing-anchor-incomplete' })
    const gap = input([bar(0, { high: 11 }), bar(1, { high: 15 }), bar(2, { high: 13 }), bar(4)], [trade(1, 1, 10, 1)],
      { requestedTo: 5 * minute - 1, coveredTo: 5 * minute - 1 })
    expect(calculateFreeTrades({ ...swing, parameters: { ...swing.parameters, bars: 4 } },
      { ...gap, now: 5 * minute, market: { ...gap.market, updatedAt: 5 * minute } }, config))
      .toMatchObject({ status: 'warming', reason: 'swing-anchor-incomplete' })
  })

  it('辅助成交更新不能把主快照旧forming价格升级为右确认，真实主刷新后才确认波段', () => {
    const candles = [bar(0, { high: 11 }), bar(1, { high: 15, low: 10 }), bar(2, { high: 14, low: 11 })]
    const frame = input(candles, [trade(1, minute + 10, 10, 2), trade(2, 2 * minute + 10, 12, 3)])
    const stale = { ...frame, now: 3 * minute + 1000, market: { ...frame.market, updatedAt: 3 * minute - 1000 } }
    expect(calculateFreeTrades(swing, stale, config)).toMatchObject({ status: 'warming', reason: 'swing-anchor-incomplete', series: [] })
    const refreshed = { ...stale, market: { ...stale.market, updatedAt: 3 * minute + 1000 } }
    expect(calculateFreeTrades(swing, refreshed, config)).toMatchObject({ status: 'ready', anchorTime: minute })
    const changedFinal = { ...refreshed, market: { ...refreshed.market,
      candles: [candles[0]!, candles[1]!, { ...candles[2]!, high: 16, close: 15 }] } }
    expect(calculateFreeTrades(swing, changedFinal, config)).toMatchObject({ status: 'warming', reason: 'swing-anchor-incomplete' })
    // 足迹、统计和TPO只使用完整真实成交，主快照旧forming价格不参与其计算。
    for (const instance of [footprint, statistics, tpo]) expect(calculateFreeTrades(instance, stale, config)).toMatchObject({ status: 'ready' })
  })

  it('波段空成交不造POC，价格分布单元资源不足则不截量', () => {
    const candles = [bar(0, { high: 11, close: 10 }), bar(1, { high: 15, low: 10, close: 14 }), bar(2, { high: 14, low: 11, close: 12 })]
    const empty = calculateFreeTrades(swing, input(candles, []), config)!
    expect(empty.profile!.levels).toEqual([])
    expect(empty.series.map(series => series.key)).toEqual(['regression'])
    expect(empty.summaries!.find(summary => summary.key === 'poc')).toBeUndefined()
    const frame = input(candles, [trade(1, minute + 10, 10, 2), trade(2, 2 * minute + 10, 12, 3, true)])
    expect(calculateFreeTrades(swing, frame, { ...config, analytics: { ...config.analytics!, maxCells: 1 } }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
  })

  it('TPO计数是UTC时间桶到价格档的去重访问，量大和重复成交不会增加同桶档次数', () => {
    const frame = input([bar(0), bar(1)], [trade(1, 0, 10, 100), trade(2, 100, 10, 200, true),
      trade(3, 1000, 12, 1), trade(4, minute, 10, 1), trade(5, minute + 1, 12, 1), trade(6, minute + 2, 12, 500)])
    const result = calculateFreeTrades(tpo, frame, config)!
    expect(result.profile).toMatchObject({ kind: 'tpo', unit: null, from: 0, to: 2 * minute, observedAt: 2 * minute })
    expect(result.profile!.levels.map(level => [level.lower, level.upper, level.value, level.buy, level.sell]))
      .toEqual([[10, 11, 2, 0, 0], [11, 12, 2, 0, 0]])
    expect(result.summaries!.find(summary => summary.key === 'tpo-count')!.value).toBe(4)
    expect(result.summaries!.find(summary => summary.key === 'poc')!.value).toBe(10.5)
  })

  it('TPO可比基础bar更细，UTC跨日桶独立；缺少成交时不虚构访问价格', () => {
    const frame = input([bar(0, { closeTime: 60 * minute - 1 })], [trade(1, 0, 10, 1), trade(2, 30 * minute, 10, 1)],
      { requestedTo: 60 * minute - 1, coveredTo: 60 * minute - 1 })
    const result = calculateFreeTrades({ ...tpo, parameters: { bars: 1, bins: 2, sessionMinutes: 30 } },
      { ...frame, market: { ...frame.market, interval: '1h' }, now: 60 * minute }, config)!
    expect(result.profile!.levels[0]!.value).toBe(2)
    const midnight = 1_440 * minute
    const crossing = input([bar(1439), bar(1440)], [trade(1, midnight - 1, 10, 1), trade(2, midnight, 10, 1)],
      { requestedFrom: midnight - minute, requestedTo: midnight + minute - 1,
        coveredFrom: midnight - minute, coveredTo: midnight + minute - 1 })
    expect(calculateFreeTrades({ ...tpo, parameters: { ...tpo.parameters, sessionMinutes: 30 } },
      { ...crossing, now: midnight + minute }, config)!.profile!.levels[0]!.value).toBe(2)
    const empty = calculateFreeTrades(tpo, input([bar(0), bar(1)], []), config)!
    expect(empty.profile!.levels).toEqual([])
    expect(empty.summaries).toEqual([{ key: 'tpo-count', value: 0, unit: null, observedAt: 2 * minute }])
  })

  it('profile单元资源限制与纯输入不可变，缺少足够闭合bars有明确warming', () => {
    const frame = example()
    const before = structuredClone(frame)
    Object.freeze(frame.supplemental!.trades!.data!.trades)
    for (const entry of frame.supplemental!.trades!.data!.trades) Object.freeze(entry)
    expect(calculateFreeTrades(tpo, frame, { ...config, analytics: { ...config.analytics!, maxCells: 1 } }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(frame).toEqual(before)
    expect(calculateFreeTrades(statistics, input([], []), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeTrades(statistics, input([bar(0)], []), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
  })

  it('合法大批成交不使用参数展开，有限输入累加溢出时拒绝输出Infinity', () => {
    const many = Array.from({ length: 200_000 }, (_, index) => trade(index, 10, 10, 1))
    const large = calculateFreeTrades({ ...footprint, parameters: { bars: 1, bins: 2 } }, input([bar(0)], many),
      { ...config, analytics: { ...config.analytics!, maxTrades: 1_000_000 } })!
    expect(large.heatmap!.cells[0]!.value).toBe(200_000)
    const overflow = input([bar(0)], [trade(1, 10, 10, 1e308), trade(2, 20, 10, 1e308)])
    for (const instance of [{ ...statistics, parameters: { bars: 1 } }, { ...footprint, parameters: { bars: 1, bins: 2 } }]) {
      const rejected = calculateFreeTrades(instance, overflow, config)!
      expect(rejected).toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
      expect(rejected.heatmap).toBeUndefined()
      expect(rejected.summaries).toBeUndefined()
    }
  })

  it('极小价差无法表示请求档宽时明确不可用，极大价格POC用稳定中点', () => {
    const tiny = input([bar(0), bar(1)], [trade(1, 10, 1e-323, 1), trade(2, minute + 10, 2e-323, 1)])
    const tinyPerBar = input([bar(0), bar(1)], [trade(1, 10, 1e-323, 1), trade(2, 20, 2e-323, 1)])
    expect(calculateFreeTrades({ ...footprint, parameters: { bars: 2, bins: 4 } }, tinyPerBar, config))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(calculateFreeTrades({ ...tpo, parameters: { ...tpo.parameters, bins: 4 } }, tiny, config))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    const huge = calculateFreeTrades(tpo, input([bar(0), bar(1)], [trade(1, 10, 1e308, 1), trade(2, minute + 10, 1.5e308, 1)]), config)!
    expect(huge.summaries!.find(summary => summary.key === 'poc')!.value).toBe(1.125e308)
    const candles = [bar(0, { high: 11 }), bar(1, { high: 15, low: 10 }), bar(2, { high: 14, low: 11 })]
    const tinySwing = input(candles, [trade(1, minute + 10, 1e-323, 1), trade(2, 2 * minute + 10, 2e-323, 1)])
    expect(calculateFreeTrades({ ...swing, parameters: { ...swing.parameters, bins: 4 } }, tinySwing, config))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
  })

  it('分档量本身、跨根摘要或回归溢出都删除整项输出，不能用NaN污染图表', () => {
    const candles = [bar(0, { high: 11 }), bar(1, { high: 15, low: 10 }), bar(2, { high: 14, low: 11 })]
    const volumeOverflow = input(candles, [trade(1, minute + 10, 10, 1e308), trade(2, 2 * minute + 10, 10, 1e308)])
    const rejectedProfile = calculateFreeTrades(swing, volumeOverflow, config)!
    expect(rejectedProfile).toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
    expect(rejectedProfile.profile).toBeUndefined()
    const summaryOverflow = input([bar(0), bar(1)], [trade(1, 10, 10, 1e308), trade(2, minute + 10, 10, 1e308)])
    expect(calculateFreeTrades(footprint, summaryOverflow, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    const hugeCandles = [bar(0, { open: 1e308, high: 1.6e308, low: 1e308, close: 1e308 }),
      bar(1, { open: 1e308, high: 1.7e308, low: 1e308, close: 1.5e308 }),
      bar(2, { open: 1e308, high: 1.6e308, low: 1e308, close: 1.4e308 })]
    expect(calculateFreeTrades(swing, input(hugeCandles, []), config))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
  })
})
