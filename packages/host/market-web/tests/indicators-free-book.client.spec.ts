/** 盘口特色指标只描述真实挂单与本地采样，不推测账户仓位。 */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { MarketCandle, MarketCandles, MarketDepthHistory, MarketDepthSnapshot, MarketDepthUpdateId } from '@deepseek-ai/dsh-host-market-binance'
import { describe, expect, it } from 'vitest'
import { calculateFreeBook } from '../src/indicators/free-book.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig } from '../src/indicators/types.ts'

const minute = 60_000
const config: IndicatorRuntimeConfig = { maxCandles: 1000, warmupCandles: 200, maxRegions: 80,
  analytics: { maxTrades: 1000, maxTradePages: 10, maxTradeWindowMs: 3_600_000, maxCells: 4000 } }
const style = { visible: true, colors: ['#0f0', '#f00', '#fff'], lineWidth: 1 as const }
const profile: IndicatorInstance = { ...style, kind: 'orderbook-profile', parameters: { bins: 4, rangePercent: 10 } }
const liquidity: IndicatorInstance = { ...style, kind: 'liquidity-heatmap', parameters: { bins: 4, rangePercent: 10 } }
const limit: IndicatorInstance = { ...style, kind: 'limit-order-heatmap', parameters: { bins: 4, rangePercent: 10 } }
const large: IndicatorInstance = { ...style, kind: 'large-orders', parameters: { threshold: 200 } }
const difference: IndicatorInstance = { ...style, kind: 'large-order-net-positions', parameters: { threshold: 200, rangePercent: 10 } }
function candle(index: number): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: 100, high: 110, low: 90, close: 100,
    volume: { value: 1, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null }
}
function sample(observedAt: number, fields: Partial<MarketDepthSnapshot> = {}): MarketDepthSnapshot {
  return { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', observedAt, exchangeTime: null,
    updateId: brandNumber<MarketDepthUpdateId>(observedAt), bids: [{ price: 99, quantity: 3 }, { price: 90, quantity: 1 }],
    asks: [{ price: 101, quantity: 2 }, { price: 110, quantity: 4 }], ...fields }
}
function depth(snapshots: readonly MarketDepthSnapshot[]): MarketDepthHistory {
  return { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', sampleIntervalMs: 5000,
    startedAt: 1000, snapshots, updatedAt: snapshots.at(-1)?.observedAt ?? 1000 }
}
function frame(snapshots: readonly MarketDepthSnapshot[], fields: Partial<IndicatorFrame> = {}): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm',
    symbol: 'BTCUSDT', pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
    category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract, candles: [candle(0), candle(1), candle(2)],
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null }, updatedAt: 1000 },
  history: [], sources: [], historyStatus: 'ready', historyError: null, generation: 1, now: 140_000,
  supplemental: { depth: { status: 'ready', data: depth(snapshots), error: null, generation: 1 } }, ...fields }
}

describe('免费盘口特色指标', () => {
  it('水平量按价格分档聚合基础数量，并记录观察时刻', () => {
    const result = calculateFreeBook(profile, frame([sample(65_000)]), config)
    expect(result).toMatchObject({ placement: 'overlay', status: 'ready', reason: null, unit: 'USDT', anchorTime: 1000,
      profile: { kind: 'book', from: 65_000, to: 140_000, observedAt: 65_000, unit: 'BTC' } })
    expect(result?.profile?.levels).toEqual([
      { lower: 90, upper: 95, value: 1, buy: 1, sell: 0, colorIndex: 0 },
      { lower: 95, upper: 100, value: 3, buy: 3, sell: 0, colorIndex: 0 },
      { lower: 100, upper: 105, value: 2, buy: 0, sell: 2, colorIndex: 1 },
      { lower: 105, upper: 110, value: 4, buy: 0, sell: 4, colorIndex: 1 },
    ])
  })

  it('大额挂单门槛使用价格乘数量，结果不推断真实持仓', () => {
    const result = calculateFreeBook(large, frame([sample(65_000)]), config)
    expect(result?.profile?.levels.map(row => [row.lower, row.value, row.buy, row.sell])).toEqual([
      [99, 3, 3, 0], [101, 2, 0, 2], [110, 4, 0, 4],
    ])
    expect(result?.summaries).toEqual([
      { key: 'bid-notional', value: 297, unit: 'USDT', observedAt: 65_000 },
      { key: 'ask-notional', value: 642, unit: 'USDT', observedAt: 65_000 },
      { key: 'book-imbalance', value: -345, unit: 'USDT', observedAt: 65_000 },
    ])
  })

  it('单次挂单量热图只占真实观察之后的一列，不铺满历史K线', () => {
    const result = calculateFreeBook(limit, frame([sample(65_000)]), config)
    expect(result).toMatchObject({ status: 'ready', heatmap: { mode: 'depth', unit: 'BTC' } })
    expect(result?.heatmap?.cells).toHaveLength(4)
    expect(result?.heatmap?.cells.every(cell => cell.from === 65_000 && cell.to === 70_000 && cell.confirmedAt === 65_000)).toBe(true)
    expect(result?.heatmap?.cells.map(cell => cell.value)).toEqual([1, 3, 2, 4])
  })

  it('盘口采样热图使用真实时间，长断档不延伸，未观察的未来不显示', () => {
    const snapshots = [sample(1000), sample(6000), sample(65_000), sample(150_000)]
    const result = calculateFreeBook(liquidity, frame(snapshots), config)
    expect(result).toMatchObject({ status: 'ready', heatmap: { mode: 'liquidity' } })
    expect(result?.heatmap?.cells.filter(cell => cell.lower === 90).map(cell => [cell.from, cell.to]))
      .toEqual([[1000, 6000], [6000, 11_000], [65_000, 70_000]])
    expect(calculateFreeBook(liquidity, frame([sample(1000)]), config))
      .toMatchObject({ status: 'warming', reason: 'sampling-history-short' })
    expect(calculateFreeBook(liquidity, frame([sample(1000)]), config)?.heatmap?.cells).toHaveLength(4)
  })

  it('大额买卖挂单差每根基础柱只保留最后真实样本，确认时刻不回写到开盘', () => {
    const snapshots = [sample(5000), sample(65_000), sample(67_000, { bids: [{ price: 99, quantity: 5 }] }), sample(125_000)]
    const result = calculateFreeBook(difference, frame(snapshots), config)
    expect(result).toMatchObject({ placement: 'pane', status: 'ready', unit: 'USDT' })
    expect(result?.series.map(row => [row.key, row.points.map(point => [point.openTime, point.value, point.confirmedAt])])).toEqual([
      ['bid-notional', [[0, 297, 5000], [60_000, 495, 67_000], [120_000, 297, 125_000]]],
      ['ask-notional', [[0, 642, 5000], [60_000, 642, 67_000], [120_000, 642, 125_000]]],
      ['book-imbalance', [[0, -345, 5000], [60_000, -147, 67_000], [120_000, -345, 125_000]]],
    ])
  })

  it('资源不足时不静默截断水平分布、热图或曲线', () => {
    const small = { ...config, analytics: { ...config.analytics!, maxCells: 2 } }
    for (const instance of [profile, large, liquidity, limit, difference]) {
      expect(calculateFreeBook(instance, frame([sample(5000), sample(65_000)]), small))
        .toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
    }
  })

  it('其他指标不被盘口计算接管，币本位和缺少显式资源均明确不可用', () => {
    const input = frame([sample(5000)])
    expect(calculateFreeBook({ ...style, kind: 'volume', parameters: {} }, input, config)).toBeNull()
    expect(calculateFreeBook(profile, { ...input, market: { ...input.market, product: 'coinm' } }, config))
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-product' })
    const { analytics: _analytics, ...noAnalytics } = config
    expect(calculateFreeBook(profile, input, noAnalytics)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
  })

  it.each(['loading', 'error', 'unavailable'] as const)('辅助来源%s不把缺失或旧数据当作当前成功', (status) => {
    expect(calculateFreeBook(profile, frame([sample(5000)], { supplemental: { depth: { status,
      data: depth([sample(5000)]), error: '来源状态', generation: 1 } } }), config))
      .toMatchObject({ status, reason: status === 'loading' ? 'source-pending' : 'source-error', series: [] })
  })

  it('尚未请求、空响应、空样本、未观察未来和空图轴分别留白', () => {
    const input = frame([sample(5000)])
    const { supplemental: _supplemental, ...withoutSupplemental } = input
    expect(calculateFreeBook(profile, withoutSupplemental, config))
      .toMatchObject({ status: 'loading', reason: 'source-pending' })
    expect(calculateFreeBook(profile, frame([], { supplemental: { depth: { status: 'ready', data: null,
      error: null, generation: 1 } } }), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeBook(profile, frame([]), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeBook(profile, frame([sample(150_000)]), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeBook(profile, { ...input, market: { ...input.market, candles: [] } }, config))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data' })
  })

  it.each([{ symbol: 'ETHUSDT' }, { baseAsset: 'ETH' }, { quoteAsset: 'USDC' }])('不同来源身份%o不可混到当前盘口', (identity) => {
    expect(calculateFreeBook(profile, frame([], { supplemental: { depth: { status: 'ready',
      data: { ...depth([sample(5000)]), ...identity }, error: null, generation: 1 } } }), config))
      .toMatchObject({ status: 'unavailable', reason: 'source-error' })
  })

  it('缺少一侧盘口不猜中点，图轴断档内样本也不移动到别的柱', () => {
    expect(calculateFreeBook(profile, frame([sample(5000, { bids: [] })]), config))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeBook(profile, frame([sample(5000, { asks: [] })]), config))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    const input = frame([sample(5000), sample(65_000), sample(125_000, { asks: [] })])
    const result = calculateFreeBook(difference, { ...input, market: { ...input.market, candles: [candle(2)] } }, config)
    expect(result).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(result?.series.every(series => series.points.length === 0)).toBe(true)
  })

  it('数量零、区间外和未达到金额门槛的档位不会生成伪热度', () => {
    const input = frame([sample(5000, { bids: [{ price: 99, quantity: 3 }, { price: 95, quantity: 0 }, { price: 89, quantity: 2 }],
      asks: [{ price: 101, quantity: 2 }, { price: 111, quantity: 4 }] })])
    expect(calculateFreeBook(profile, input, config)?.profile?.levels.map(row => row.value)).toEqual([3, 2])
    const highThreshold: IndicatorInstance = { ...large, parameters: { threshold: 1000 } }
    const result = calculateFreeBook(highThreshold, input, config)
    expect(result).toMatchObject({ status: 'ready', profile: { levels: [] } })
    expect(result?.summaries?.map(summary => summary.value)).toEqual([0, 0, 0])
    const edge: IndicatorInstance = { ...large, parameters: { threshold: 297 } }
    expect(calculateFreeBook(edge, input, config)?.profile?.levels.map(row => row.lower)).toEqual([99, 111])
  })

  it('同档买卖量相加而不抵消，颜色表达当前较大一侧', () => {
    const input = frame([sample(5000, { bids: [{ price: 99, quantity: 2 }], asks: [{ price: 99, quantity: 3 }] })])
    expect(calculateFreeBook(profile, input, config)?.profile?.levels).toEqual([
      { lower: 99, upper: 103.95, buy: 2, sell: 3, value: 5, colorIndex: 1 },
    ])
  })

  it('观察数组不变，乱序样本按真实时刻绘制，最后列截到当前时刻', () => {
    const first = sample(5000)
    const second = sample(7000)
    const snapshots = Object.freeze([Object.freeze(second), Object.freeze(first)])
    const result = calculateFreeBook(liquidity, frame(snapshots, { now: 8000 }), config)
    expect(snapshots.map(snapshot => snapshot.observedAt)).toEqual([7000, 5000])
    expect(result?.heatmap?.cells.filter(cell => cell.lower === 90).map(cell => [cell.from, cell.to])).toEqual([[5000, 7000], [7000, 8000]])
    expect(calculateFreeBook(profile, frame(snapshots, { now: 8000 }), config)?.profile?.observedAt).toBe(7000)
  })

  it('价格区间和数量累加溢出时不产生Infinity或NaN', () => {
    const hugePrice = frame([sample(5000, { bids: [{ price: 1.7e308, quantity: 1 }], asks: [{ price: 1.79e308, quantity: 1 }] })])
    expect(calculateFreeBook(profile, hugePrice, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    const hugeQuantity = frame([sample(5000, { bids: [{ price: 99, quantity: 1e308 }, { price: 98, quantity: 1e308 }] })])
    for (const instance of [profile, large, liquidity, difference]) {
      expect(calculateFreeBook(instance, hugeQuantity, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    }
    const tiny = frame([sample(5000, { bids: [{ price: 1e-323, quantity: 1 }], asks: [{ price: 1e-323, quantity: 1 }] })])
    expect(calculateFreeBook(profile, tiny, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    const tinyBins: IndicatorInstance = { ...profile, parameters: { bins: 100, rangePercent: 50 } }
    expect(calculateFreeBook(tinyBins, tiny, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
  })
})
