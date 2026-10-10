/** 七类基础形态和UTC开盘区间的闭合确认、锚点与缺口回归。 */
import { describe, expect, it } from 'vitest'
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateFeaturedBasic } from '../src/indicators/featured-basic.ts'
import type { IndicatorAnnotationKey, IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig } from '../src/indicators/types.ts'

const minute = 60_000
const day = 1_440 * minute
const config: IndicatorRuntimeConfig = { maxCandles: 1_000, warmupCandles: 100, maxRegions: 80 }
const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const patterns: IndicatorInstance = { ...style, kind: 'patterns',
  parameters: { left: 1, right: 1, tolerance: 1, lookback: 100, dojiRatio: 0.1, shadowRatio: 2 } }
const opening: IndicatorInstance = { ...style, kind: 'opening-range', parameters: { minutes: 60 } }
function bar(index: number, fields: Partial<MarketCandle> = {}, duration = minute): MarketCandle {
  return { openTime: index * duration, closeTime: (index + 1) * duration - 1, open: 10, high: 12, low: 10, close: 12,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null, ...fields }
}
function frame(candles: readonly MarketCandle[], fields: Partial<IndicatorFrame> = {}, interval: CandleInterval = '1m'): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval, contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: day, error: null }, candles, updatedAt: day },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: day, generation: 0, ...fields }
}
function markers(input: IndicatorFrame, instance: IndicatorInstance = patterns, settings = config) {
  return calculateFeaturedBasic(input, instance, settings)!.markers ?? []
}
function labels(input: IndicatorFrame, instance: IndicatorInstance = patterns): readonly IndicatorAnnotationKey[] {
  return markers(input, instance).map(marker => marker.labelKey)
}
function doubleTop(): MarketCandle[] {
  return [
    { high: 6, low: 4, close: 5 }, { high: 10, low: 5, close: 8 }, { high: 7, low: 4, close: 6 },
    { high: 6, low: 2, close: 4 }, { high: 7, low: 4, close: 6 }, { high: 10.05, low: 5, close: 8 },
    { high: 7, low: 4, close: 6 }, { high: 5, low: 1, close: 1.5 },
  ].map((fields, index) => bar(index, { ...fields, open: fields.close + 0.5 }))
}
function openingDay(offset = 0): MarketCandle[] {
  return [
    { high: 10, low: 5, close: 8 }, { high: 12, low: 4, close: 10 }, { high: 11, low: 6, close: 9 }, { high: 13, low: 5, close: 11 },
    { high: 14, low: 5, close: 13 }, { high: 15, low: 10, close: 14 }, { high: 10, low: 2, close: 3 }, { high: 17, low: 10, close: 16 },
  ].map((fields, index) => bar(index, { ...fields, open: fields.close - 1,
    openTime: offset + index * 15 * minute, closeTime: offset + (index + 1) * 15 * minute - 1 }, 15 * minute))
}

describe('基础蜡烛与双顶底形态', () => {
  it('只处理所属指标，空轴留白，无事件的已闭合轴仍ready', () => {
    expect(calculateFeaturedBasic(frame([]), { ...style, kind: 'volume', parameters: {} }, config)).toBeNull()
    expect(calculateFeaturedBasic(frame([]), patterns, config)).toMatchObject({ status: 'warming', reason: 'not-enough-data', markers: [] })
    expect(calculateFeaturedBasic(frame([bar(0)]), patterns, config)).toMatchObject({ status: 'ready', reason: null, markers: [] })
  })

  it('吞没只比较真实相邻反色实体，确认和标记均属于第二根闭合柱', () => {
    const bull = [bar(0, { open: 12, close: 10, high: 13, low: 9 }), bar(1, { open: 9, close: 13, high: 14, low: 8 })]
    expect(markers(frame(bull))).toContainEqual({ id: `patterns:bullish-engulfing:${minute}`, openTime: minute,
      value: 8, confirmedAt: 2 * minute, labelKey: 'bullish-engulfing', direction: 'up', colorIndex: 0 })
    const bear = [bar(0, { open: 10, close: 12, high: 13, low: 9 }), bar(1, { open: 13, close: 9, high: 14, low: 8 })]
    expect(labels(frame(bear))).toContain('bearish-engulfing')
    expect(labels(frame([bull[0]!, { ...bull[1]!, openTime: 2 * minute, closeTime: 3 * minute - 1 }]))).not.toContain('bullish-engulfing')
    expect(labels(frame(bull, { now: 2 * minute - 1 }))).not.toContain('bullish-engulfing')
    const sameBody = [bull[0]!, bar(1, { open: 10, close: 12, high: 13, low: 9 })]
    expect(labels(frame(sameBody))).not.toContain('bullish-engulfing')
    const sameBearBody = [bear[0]!, bar(1, { open: 12, close: 10, high: 13, low: 9 })]
    expect(labels(frame(sameBearBody))).not.toContain('bearish-engulfing')
    expect(labels(frame([bear[0]!, bar(1, { open: 12, close: 9, high: 13, low: 8 })]))).toContain('bearish-engulfing')
  })

  it('十字、锤子和射击星采用明示几何阈值，零区间不造形态', () => {
    const input = frame([bar(0, { open: 10, close: 10.1, high: 12, low: 8 }),
      bar(1, { open: 10, close: 11, high: 11.2, low: 7 }), bar(2, { open: 10, close: 11, high: 14, low: 9.8 }),
      bar(3, { open: 10, close: 10, high: 10, low: 10 })])
    expect(labels(input)).toEqual(['doji', 'hammer', 'shooting-star'])
    expect(markers(input).map(marker => [marker.direction, marker.colorIndex])).toEqual([['neutral', 2], ['up', 0], ['down', 1]])
    expect(labels(frame([bar(0, { open: 10, close: 10.1, high: 12, low: 8 })]),
      { ...patterns, parameters: { ...patterns.parameters, dojiRatio: 0.01 } })).toEqual([])
  })

  it('双顶在第二峰右确认前不成立，后续颈线闭合穿越才发真实触发柱信号', () => {
    const candles = doubleTop()
    expect(labels(frame(candles.slice(0, 6)))).not.toContain('double-top')
    expect(labels(frame(candles.slice(0, 7)))).not.toContain('double-top')
    const result = markers(frame(candles)).find(marker => marker.labelKey === 'double-top')
    expect(result).toEqual({ id: `patterns:double-top:${7 * minute}`, openTime: 7 * minute,
      value: 5, confirmedAt: 8 * minute, labelKey: 'double-top', direction: 'down', colorIndex: 1 })
    expect(labels(frame(candles, { now: 8 * minute - 1 }))).not.toContain('double-top')
    expect(labels(frame([...candles, bar(8, { open: 1.5, high: 4, low: 1, close: 1.8 })])).filter(key => key === 'double-top')).toHaveLength(1)
  })

  it('双底使用L-H-L与颈线上穿，峰值容差和整个形成跨度都有上限', () => {
    const bottom = doubleTop().map(candle => ({ ...candle,
      open: 20 - candle.open, close: 20 - candle.close, high: 20 - candle.low, low: 20 - candle.high }))
    expect(labels(frame(bottom))).toContain('double-bottom')
    const far = doubleTop()
    far[5] = { ...far[5]!, high: 11 }
    expect(labels(frame(far))).not.toContain('double-top')
    expect(labels(frame(doubleTop()), { ...patterns, parameters: { ...patterns.parameters, lookback: 5 } })).not.toContain('double-top')
    expect(labels(frame(doubleTop()), { ...patterns, parameters: { ...patterns.parameters, lookback: 3 } })).not.toContain('double-top')
    expect(labels(frame(bottom), { ...patterns, parameters: { ...patterns.parameters, lookback: 5 } })).not.toContain('double-bottom')
  })

  it('双顶底不穿越数据缺口或等高平台，颈线仅触及不算突破', () => {
    const candles = doubleTop()
    const gap = candles.filter((_, index) => index !== 4)
    expect(labels(frame(gap))).not.toContain('double-top')
    const plateau = [...candles]
    plateau[2] = { ...plateau[2]!, high: 10 }
    expect(labels(frame(plateau))).not.toContain('double-top')
    const touch = [...candles]
    touch[7] = { ...touch[7]!, close: 2 }
    expect(labels(frame(touch))).not.toContain('double-top')
  })

  it('同根同时出现高低分形不能顺次构成三点形态，单向高点也不当作双顶', () => {
    const outside = [{ high: 5, low: 3 }, { high: 7, low: 1 }, { high: 5, low: 3 },
      { high: 7, low: 1 }, { high: 5, low: 3 }, { high: 7, low: 1 }, { high: 5, low: 3 }]
      .map((fields, index) => bar(index, { ...fields, open: 3.5, close: 4 }))
    expect(labels(frame(outside)).filter(key => key === 'double-top' || key === 'double-bottom')).toEqual([])
    const highs = [5, 7, 5, 7, 5, 7, 5].map((high, index) =>
      bar(index, { high, low: 2 - index * 0.1, open: 3, close: 4 }))
    expect(labels(frame(highs)).filter(key => key === 'double-top' || key === 'double-bottom')).toEqual([])
  })

  it('历史已完成的双顶底只消费候选，不在后来的可视柱重复发历史信号', () => {
    const top = doubleTop()
    const bottom = top.map(candle => ({ ...candle,
      open: 20 - candle.open, close: 20 - candle.close, high: 20 - candle.low, low: 20 - candle.high }))
    for (const candles of [top, bottom]) {
      expect(labels(frame([bar(8)], { history: candles })).filter(key => key === 'double-top' || key === 'double-bottom')).toEqual([])
    }
  })

  it('历史只参与确认，重复柱使用可视修正值，事件输出与合并窗口都受配置限制', () => {
    const candles = doubleTop()
    const input = frame([candles[7]!], { history: candles.slice(0, 7) })
    expect(labels(input)).toEqual(['double-top'])
    expect(labels(input, patterns)).not.toContain('doji')
    expect(markers(input, patterns, { ...config, maxCandles: 3 })).toEqual([])
    const dojis = [bar(0, { open: 10, close: 10, high: 12, low: 8 }), bar(1, { open: 10, close: 10, high: 12, low: 8 })]
    expect(markers(frame(dojis), patterns, { ...config, maxRegions: 1 }).map(marker => marker.openTime)).toEqual([minute])
    const revised = frame([bar(1)], { history: dojis })
    expect(markers(revised)).toEqual([])
  })
})

describe('UTC开盘区间', () => {
  it('完整四根15分柱确认区间，恰等上界不算突破，每方向每天只标一次', () => {
    const candles = openingDay()
    const result = calculateFeaturedBasic(frame(candles, {}, '15m'), opening, config)!
    expect(result).toMatchObject({ status: 'ready', reason: null, anchorTime: 0, unit: 'USDT' })
    expect(result.series.map(series => [series.key, series.colorIndex, series.points.map(point => point.value)])).toEqual([
      ['upper', 0, [13, 13, 13, 13]], ['lower', 1, [4, 4, 4, 4]],
    ])
    expect(result.series[0]!.points[0]).toEqual({ openTime: 60 * minute, value: 13, confirmedAt: 60 * minute })
    expect(result.markers?.map(marker => [marker.openTime, marker.labelKey, marker.confirmedAt, marker.colorIndex])).toEqual([
      [75 * minute, 'opening-up', 90 * minute, 2], [90 * minute, 'opening-down', 105 * minute, 3],
    ])
  })

  it('形成窗口没闭合不绘图，当前未闭合突破也不生成事件', () => {
    const candles = openingDay()
    expect(calculateFeaturedBasic(frame(candles.slice(0, 4), { now: 59 * minute }, '15m'), opening, config))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [], markers: [] })
    const result = calculateFeaturedBasic(frame(candles.slice(0, 6), { now: 89 * minute }, '15m'), opening, config)!
    expect(result.series[0]!.points).toHaveLength(2)
    expect(result.markers).toEqual([])
  })

  it('首根锚、连续性、精确duration或最后边界缺少任一条件都留白', () => {
    const candles = openingDay()
    for (const incomplete of [candles.slice(1), candles.filter((_, index) => index !== 2),
      candles.map((candle, index) => index === 1 ? { ...candle, closeTime: candle.closeTime - 1 } : candle)]) {
      expect(calculateFeaturedBasic(frame(incomplete, {}, '15m'), opening, config))
        .toMatchObject({ status: 'warming', reason: 'anchor-incomplete', series: [], markers: [] })
    }
  })

  it('范围后的缺口不抹掉已确认水平线和旧事件，但禁止缺口后声称首次突破', () => {
    const candles = openingDay()
    const result = calculateFeaturedBasic(frame(candles.filter((_, index) => index !== 6), {}, '15m'), opening, config)!
    expect(result.series[0]!.points).toHaveLength(3)
    expect(result.markers?.map(marker => marker.labelKey)).toEqual(['opening-up'])
    const beforeAnyBreak = calculateFeaturedBasic(frame(candles.filter((_, index) => index !== 4), {}, '15m'), opening, config)!
    expect(beforeAnyBreak.series[0]!.points).toHaveLength(3)
    expect(beforeAnyBreak.markers).toEqual([])
  })

  it('历史补齐锚点后恢复，同日历史不足时透传加载或错误状态', () => {
    const candles = openingDay()
    const result = calculateFeaturedBasic(frame(candles.slice(4), { history: candles.slice(0, 4) }, '15m'), opening, config)!
    expect(result.series[0]!.points).toHaveLength(4)
    for (const historyStatus of ['loading', 'error'] as const) {
      expect(calculateFeaturedBasic(frame(candles.slice(4), { historyStatus, historyError: '来源中断' }, '15m'), opening, config))
        .toMatchObject({ status: historyStatus, reason: historyStatus === 'loading' ? 'source-pending' : 'source-error' })
    }
    expect(calculateFeaturedBasic(frame(candles, {}, '15m'), opening, { ...config, maxCandles: 5 }))
      .toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
  })

  it('日切换独立形成范围和首突破，旧事件不挪到当前日', () => {
    const candles = [...openingDay(), ...openingDay(day)]
    const result = calculateFeaturedBasic(frame(candles, { now: 2 * day }, '15m'), opening, config)!
    expect(result.markers?.map(marker => marker.openTime)).toEqual([75 * minute, 90 * minute, day + 75 * minute, day + 90 * minute])
    expect(result.markers?.every(marker => marker.confirmedAt <= 2 * day)).toBe(true)
  })

  it('周期不支持或不整除开盘窗口时拒绝，单根1h和五根3m可精确形成各自范围', () => {
    for (const interval of ['2h', '1d', '3d', '1w', '1M'] as const) {
      expect(calculateFeaturedBasic(frame([bar(0)], {}, interval), opening, config))
        .toMatchObject({ status: 'unavailable', reason: 'unsupported-interval' })
    }
    expect(calculateFeaturedBasic(frame([bar(0)], {}, '30m'), { ...opening, parameters: { minutes: 15 } }, config))
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-interval' })
    expect(calculateFeaturedBasic(frame([bar(0, {}, 60 * minute), bar(1, {}, 60 * minute)], {}, '1h'), opening, config)!.series[0]!.points)
      .toHaveLength(1)
    const threeMinute = Array.from({ length: 6 }, (_, index) => bar(index, {}, 3 * minute))
    expect(calculateFeaturedBasic(frame(threeMinute, {}, '3m'), { ...opening, parameters: { minutes: 15 } }, config)!.series[0]!.points)
      .toHaveLength(1)
  })

  it('空轴留白且仅返回可视区事件，未来历史不能超出最后可视柱的可知时刻', () => {
    expect(calculateFeaturedBasic(frame([], {}, '15m'), opening, config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    const candles = openingDay()
    const result = calculateFeaturedBasic(frame([candles[4]!], { history: candles }, '15m'), opening, config)!
    expect(result.markers).toEqual([])
    expect(result.series[0]!.points.map(point => point.openTime)).toEqual([60 * minute])
    const afterBreaks = calculateFeaturedBasic(frame([candles[7]!], { history: candles.slice(0, 7) }, '15m'), opening, config)!
    expect(afterBreaks.markers).toEqual([])
  })
})
