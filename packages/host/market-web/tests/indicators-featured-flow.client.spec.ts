/** 主动买卖成交量差与UTC日CVD只使用真实原始数量。 */
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { describe, expect, it } from 'vitest'
import { calculateFeaturedFlow } from '../src/indicators/featured-flow.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorResult } from '../src/indicators/types.ts'

const minute = 60_000
const day = 86_400_000
const config = { maxCandles: 10_000, warmupCandles: 1000, maxRegions: 80 }
const style = { visible: true, lineWidth: 1 as const, colors: ['#fff', '#0f0', '#f00', '#0ff', '#f0f'] }
const net: IndicatorInstance = { ...style, kind: 'futures-net-inflow', parameters: {} }
const cvd: IndicatorInstance = { ...style, kind: 'cvd-divergence', parameters: { left: 1, right: 1, minSeparation: 2, maxSeparation: 60 } }
function bar(index: number, delta = 2, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1,
    open: 10, high: 11, low: 9, close: 10, volume: { value: 10, unit: 'BTC', kind: 'base-asset' },
    quoteVolume: { value: 100, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
    takerBuyVolume: { value: (delta + 10) / 2, unit: 'BTC', kind: 'base-asset' },
    takerBuyQuoteVolume: { value: (delta + 10) * 5, unit: 'USDT', kind: 'quote-asset' }, ...fields }
}
function frame(candles: readonly MarketCandle[], fields: Partial<IndicatorFrame> = {}): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null }, candles, updatedAt: 1 },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: 2 * day, generation: 1, ...fields }
}
function values(result: IndicatorResult | null, key: 'cvd' | 'delta' | 'buy-sell-delta') {
  return result?.series.find(series => series.key === key)?.points.map(point => point.value) ?? []
}

describe('真实主动买卖量特色指标', () => {
  it('非本模块的指标交由其公式处理', () => {
    expect(calculateFeaturedFlow(frame([]), { ...style, kind: 'volume', parameters: {} }, config)).toBeNull()
  })

  it('主动买卖成交额差为2倍买额减总额，零和负值均保真', () => {
    const result = calculateFeaturedFlow(frame([bar(0, 2), bar(1, -4), bar(2, 0)]), net, config)
    expect(result).toMatchObject({ status: 'ready', placement: 'pane', unit: 'USDT', anchorTime: null })
    expect(values(result, 'buy-sell-delta')).toEqual([20, -40, 0])
    expect(result?.series[0]).toMatchObject({ type: 'histogram', colorIndex: 0, negativeColorIndex: 1 })
  })

  it('真实零成交量保留零值，当前柱修订通过重算替换而不重复累计', () => {
    const zero = bar(0, 0, { volume: { value: 0, unit: 'BTC', kind: 'base-asset' },
      quoteVolume: { value: 0, unit: 'USDT', kind: 'quote-asset' },
      takerBuyVolume: { value: 0, unit: 'BTC', kind: 'base-asset' },
      takerBuyQuoteVolume: { value: 0, unit: 'USDT', kind: 'quote-asset' } })
    expect(values(calculateFeaturedFlow(frame([zero]), net, config), 'buy-sell-delta')).toEqual([0])
    expect(values(calculateFeaturedFlow(frame([zero]), cvd, config), 'cvd')).toEqual([0])
    const input = frame([bar(0, 2), bar(1, 1)], { now: minute + 1 })
    expect(values(calculateFeaturedFlow(input, cvd, config), 'cvd')).toEqual([2, 3])
    const revised = { ...input, market: { ...input.market, candles: [bar(0, 2), bar(1, -4)] } }
    expect(values(calculateFeaturedFlow(revised, cvd, config), 'cvd')).toEqual([2, -2])
    expect(values(calculateFeaturedFlow(revised, cvd, config), 'cvd')).toEqual([2, -2])
  })

  it('CVD用基础数量独立delta累计，UTC日切换从真实零锚重新开始', () => {
    const result = calculateFeaturedFlow(frame([bar(0, 2), bar(1, -4), bar(1440, 3), bar(1441, 0)]), cvd, config)
    expect(values(result, 'delta')).toEqual([2, -4, 3, 0])
    expect(values(result, 'cvd')).toEqual([2, -2, 3, 3])
    expect(result).toMatchObject({ status: 'ready', unit: 'BTC', anchorTime: day })
    expect(result?.series[1]).toMatchObject({ colorIndex: 1, negativeColorIndex: 2 })
  })

  it('预热前缀参与累计但不扩充可视轴，重复柱使用最新真实值', () => {
    const history = [bar(1, 9), bar(0, 2)]
    const result = calculateFeaturedFlow(frame([bar(1, 4), bar(2, 1)], { history }), cvd, config)
    expect(values(result, 'cvd')).toEqual([6, 7])
    expect(result?.series[0]?.points.map(point => point.openTime)).toEqual([minute, 2 * minute])
    expect(history.map(candle => candle.openTime)).toEqual([minute, 0])
  })

  it('缺00:00锚或日内断档后只显示独立可知delta，不猜累计', () => {
    const result = calculateFeaturedFlow(frame([bar(0), bar(2), bar(3), bar(1440), bar(1441)]), cvd, config)
    expect(values(result, 'cvd')).toEqual([2, 2, 4])
    expect(values(result, 'delta')).toEqual([2, 2, 2, 2, 2])
    expect(result).toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
    expect(calculateFeaturedFlow(frame([bar(1)]), cvd, config)).toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
  })

  it('缺主动量使当日后缀累计不可用，下一完整日重建', () => {
    const result = calculateFeaturedFlow(frame([bar(0), bar(1, 2, { takerBuyVolume: null }), bar(2), bar(1440)]), cvd, config)
    expect(values(result, 'cvd')).toEqual([2, 2])
    expect(values(result, 'delta')).toEqual([2, 2, 2])
    expect(result).toMatchObject({ status: 'unavailable', reason: 'taker-data-missing' })
    expect(calculateFeaturedFlow(frame([bar(0, 2, { takerBuyQuoteVolume: null })]), net, config))
      .toMatchObject({ status: 'unavailable', reason: 'taker-data-missing' })
  })

  it('USD-M无账户流入推测；币本位不混用张数和币量', () => {
    const input = frame([bar(0)])
    const coin = { ...input, market: { ...input.market, product: 'coinm' as const } }
    expect(calculateFeaturedFlow(coin, net, config)).toMatchObject({ status: 'unavailable', reason: 'unsupported-product' })
    expect(calculateFeaturedFlow(coin, cvd, config)).toMatchObject({ status: 'unavailable', reason: 'unsupported-product' })
  })

  it.each(['3d', '1w', '1M'] as const)('CVD不将%s整柱切成虚构日内数据', (interval) => {
    const input = frame([bar(0)])
    expect(calculateFeaturedFlow({ ...input, market: { ...input.market, interval } }, cvd, config))
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-interval' })
  })

  it.each(['loading', 'error'] as const)('日锚预热%s保留已有独立delta和来源诊断', (historyStatus) => {
    const result = calculateFeaturedFlow(frame([bar(1)], { historyStatus }), cvd, config)
    expect(values(result, 'delta')).toEqual([2])
    expect(result).toMatchObject({ status: historyStatus, reason: historyStatus === 'loading' ? 'source-pending' : 'source-error' })
  })

  it('空行情和资源裁剪后丢失日锚均明确预热状态', () => {
    expect(calculateFeaturedFlow(frame([]), net, config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFeaturedFlow(frame([]), cvd, config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFeaturedFlow(frame([bar(0), bar(1), bar(2)]), cvd, { ...config, maxCandles: 2 }))
      .toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
  })

  it('真实右确认柱收盘后才给出同日常规底背离，价格连线沿原始分形位置', () => {
    const candles = [bar(0, 2), bar(1, -4, { low: 8 }), bar(2, 4), bar(3, 1, { low: 7 }), bar(4, 1)]
    const before = calculateFeaturedFlow(frame(candles, { now: 5 * minute - 1 }), cvd, config)
    expect(before?.markers).toEqual([])
    const confirmed = calculateFeaturedFlow(frame(candles, { now: 5 * minute }), cvd, config)
    expect(confirmed?.markers).toEqual([expect.objectContaining({ openTime: 4 * minute, value: 9, confirmedAt: 5 * minute,
      labelKey: 'bullish-divergence', direction: 'up', colorIndex: 3 })])
    expect(confirmed?.segments).toEqual([expect.objectContaining({ from: minute, to: 3 * minute,
      fromValue: 8, toValue: 7, confirmedAt: 5 * minute })])
  })

  it('顶背离比较同日两价格高点的真实CVD，事件上限有界且不改变输入', () => {
    const candles = [bar(0, 1), bar(1, 4, { high: 12 }), bar(2, -4), bar(3, -1, { high: 13 }), bar(4, 1),
      bar(5, -1, { high: 14 }), bar(6, -1)]
    candles.forEach(candle => Object.freeze(candle))
    Object.freeze(candles)
    const result = calculateFeaturedFlow(frame(candles), cvd, { ...config, maxRegions: 1 })
    expect(result?.markers).toHaveLength(1)
    expect(result?.segments).toHaveLength(1)
    expect(result?.markers?.[0]).toMatchObject({ labelKey: 'bearish-divergence', direction: 'down', colorIndex: 4 })
  })

  it('不同UTC日、相同极值、分隔超界及未改变CVD均不产生背离', () => {
    const candles = [bar(0), bar(1, 0, { low: 8 }), bar(2, 0), bar(3, 0, { low: 7 }), bar(4)]
    expect(calculateFeaturedFlow(frame(candles), cvd, config)?.markers).toEqual([])
    const capped: IndicatorInstance = { ...style, kind: 'cvd-divergence', parameters: { ...cvd.parameters, minSeparation: 3 } }
    expect(calculateFeaturedFlow(frame(candles), capped, config)?.markers).toEqual([])
    const distant: IndicatorInstance = { ...style, kind: 'cvd-divergence', parameters: { ...cvd.parameters, minSeparation: 1, maxSeparation: 1 } }
    expect(calculateFeaturedFlow(frame(candles), distant, config)?.markers).toEqual([])
    const cross = [bar(1438), bar(1439, -4, { low: 8 }), bar(1440), bar(1441, 2, { low: 7 }), bar(1442)]
    expect(calculateFeaturedFlow(frame(cross), cvd, config)?.markers).toEqual([])
  })

  it('缺日锚的分形不猜CVD背离，累计超出有限数值时后缀留白', () => {
    const incomplete = [bar(1), bar(2, -4, { low: 8 }), bar(3, 4), bar(4, 2, { low: 7 }), bar(5)]
    expect(calculateFeaturedFlow(frame(incomplete), cvd, config)?.markers).toEqual([])
    const huge = [bar(0), bar(1)].map(candle => ({ ...candle,
      volume: { value: 1e308, unit: 'BTC', kind: 'base-asset' as const },
      takerBuyVolume: { value: 1e308, unit: 'BTC', kind: 'base-asset' as const } }))
    const result = calculateFeaturedFlow(frame(huge), cvd, config)
    expect(values(result, 'cvd')).toEqual([1e308])
    expect(result).toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
  })
})
