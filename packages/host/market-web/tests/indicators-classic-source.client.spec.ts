/** 多周期经典指标的真实源归一、可知时刻和UTC枢轴。 */
import { describe, expect, it, vi } from 'vitest'
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateClassicSource } from '../src/indicators/classic-source.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorResult, IndicatorSource } from '../src/indicators/types.ts'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const style = { visible: true, colors: ['#112233', '#445566'], lineWidth: 1 as const }
const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`)
function bar(openTime: number, duration = minute, close = 15): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 10, high: 20, low: 5, close,
    volume: { value: 2, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }
}
function source(interval: CandleInterval, candles: readonly MarketCandle[], status: IndicatorSource['status'] = 'ready'): IndicatorSource {
  return { interval, candles, status, error: status === 'error' ? '来源失败' : null, generation: 3 }
}
function frame(candles: readonly MarketCandle[], sources: readonly IndicatorSource[] = [], interval: CandleInterval = '1m', now = 10 * day): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval, contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: now, error: null }, candles, updatedAt: now },
  history: [bar(0)], historyStatus: 'ready', historyError: null, sources, now, generation: 7 }
}
const macd = (timeframe: CandleInterval = '1h'): IndicatorInstance => ({ ...style, kind: 'mtf-macd', parameters: { timeframe, fast: 12, slow: 26, signal: 9 } })
const trend = (timeframe: CandleInterval = '1h'): IndicatorInstance => ({ ...style, kind: 'mtf-supertrend', parameters: { timeframe, period: 10, multiplier: 3 } })
const pivots = (period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance => ({ ...style, kind: 'pivots', parameters: { period } })
const calculate = vi.fn((input: IndicatorFrame, instance: IndicatorInstance): IndicatorResult => ({
  algorithmVersion: 1, kind: instance.kind, placement: instance.kind === 'macd' ? 'pane' : 'overlay', status: 'ready', reason: null,
  series: [{ key: instance.kind === 'macd' ? 'dif' : 'supertrend', type: 'line', colorIndex: 0,
    points: input.market.candles.map(candle => ({
      openTime: candle.openTime, value: candle.close, confirmedAt: candle.closeTime + 1, colorIndex: 1,
    })) }],
  directions: instance.kind === 'supertrend' ? input.market.candles.map(candle => ({
    openTime: candle.openTime, value: 'up', confirmedAt: candle.closeTime + 1,
  })) : [],
  regions: [], candles: [], unit: 'USDT', anchorTime: null,
}))

describe('多周期经典来源', () => {
  it('不处理普通指标', () => {
    expect(calculateClassicSource(frame([]), { ...style, kind: 'volume', parameters: {} }, calculate)).toBeNull()
  })
  it.each([macd(), trend(), pivots()])('缺少真实源保持等待：$kind', (instance) => {
    expect(calculateClassicSource(frame([]), instance, calculate)).toMatchObject({ kind: instance.kind, status: 'loading', reason: 'source-pending', series: [] })
  })
  it.each([{ instance: macd('1m'), interval: '1m' as const }, { instance: trend('1h'), interval: '1d' as const },
    { instance: pivots('1d'), interval: '3d' as const }])('拒绝不适用源周期：$instance.kind', ({ instance, interval }) => {
    expect(calculateClassicSource(frame([], [], interval), instance, calculate)).toMatchObject({ status: 'unavailable', reason: 'requires-higher-interval' })
  })
  it('MACD使用独立真实源输入与原种类，不把基础预热冒充源预热', () => {
    const input = frame([bar(2 * hour)], [source('1h', [bar(0, hour), bar(hour, hour)])])
    calculate.mockClear()
    const result = calculateClassicSource(input, macd(), calculate)
    expect(calculate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      market: { ...input.market, interval: '1h', candles: input.sources[0]!.candles }, history: [], historyStatus: 'ready', historyError: null,
      sources: input.sources, generation: 7,
    }), { ...style, kind: 'macd', parameters: { fast: 12, slow: 26, signal: 9 } }, 'mtf-macd')
    expect(result).toMatchObject({ kind: 'mtf-macd', placement: 'pane', status: 'ready', unit: 'USDT' })
  })
  it('历史基础柱只使用当时已经闭合的源值，不把HTF终值回填到开始', () => {
    const result = calculateClassicSource(frame([bar(hour - minute), bar(hour), bar(hour + minute), bar(2 * hour)],
      [source('1h', [bar(0, hour, 11), bar(hour, hour, 19)])]), macd(), calculate)
    expect(result?.series[0]?.points).toEqual([
      { openTime: hour, value: 11, confirmedAt: hour, colorIndex: 1 },
      { openTime: hour + minute, value: 11, confirmedAt: hour, colorIndex: 1 },
      { openTime: 2 * hour, value: 19, confirmedAt: 2 * hour, colorIndex: 1 },
    ])
  })
  it('只在真实当前基础柱显示暂定HTF值，方向保留相同确认时刻', () => {
    const input = frame([bar(hour), bar(hour + minute)], [source('1h', [bar(0, hour, 11), bar(hour, hour, 19)])], '1m', hour + minute + 1)
    const result = calculateClassicSource(input, trend(), calculate)
    expect(result?.series[0]?.points).toEqual([
      { openTime: hour, value: 11, confirmedAt: hour, colorIndex: 1 },
      { openTime: hour + minute, value: 19, confirmedAt: 2 * hour, colorIndex: 1 },
    ])
    expect(result?.directions).toEqual([
      { openTime: hour, value: 'up', confirmedAt: hour }, { openTime: hour + minute, value: 'up', confirmedAt: 2 * hour },
    ])
    expect(calculate.mock.calls.at(-1)?.[1]).toEqual({ ...style, kind: 'supertrend', parameters: { period: 10, multiplier: 3 } })
  })
  it('已离开当前时刻的最后一根历史柱也不能使用暂定源值', () => {
    const result = calculateClassicSource(frame([bar(hour + minute)], [source('1h', [bar(hour, hour, 19)])], '1m', 4 * hour), macd(), calculate)
    expect(result).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(result?.series[0]?.points).toEqual([])
  })
  it.each(['loading', 'error'] as const)('刷新为%s时保留已有源曲线与明确状态', (status) => {
    const result = calculateClassicSource(frame([bar(hour)], [source('1h', [bar(0, hour)], status)]), macd(), calculate)
    expect(result).toMatchObject({ status, reason: status === 'loading' ? 'source-pending' : 'source-error' })
    expect(result?.series[0]?.points).toHaveLength(1)
    expect(calculate.mock.calls.at(-1)?.[0]).toMatchObject({ historyStatus: status, historyError: status === 'error' ? '来源失败' : null })
  })
  it('源已完成但无数据时留白', () => {
    expect(calculateClassicSource(frame([bar(hour)], [source('1h', [])]), macd(), calculate)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
  })
})

describe('经典枢轴点', () => {
  it('当日只使用前一完整UTC日的HLC，五条线按公式计算', () => {
    const start = utc('2026-10-10')
    const result = calculateClassicSource(frame([bar(start), bar(start + minute)], [source('1d', [bar(start - day, day), bar(start, day, 99)])], '1m', start + 2 * minute), pivots(), calculate)
    expect(result?.series.map(item => [item.key, item.colorIndex])).toEqual([['pivot', 0], ['r1', 1], ['s1', 2], ['r2', 3], ['s2', 4]])
    const expected = [40 / 3, 65 / 3, 20 / 3, 85 / 3, -5 / 3]
    for (const [index, item] of result!.series.entries()) {
      for (const point of item.points) expect(point.value).toBeCloseTo(expected[index]!, 12)
    }
    expect(result?.series[0]?.points[0]).toEqual({ openTime: start, value: 40 / 3, confirmedAt: start })
  })
  it.each([{ period: '1w' as const, current: utc('2026-10-05'), previous: utc('2026-09-28') },
    { period: '1M' as const, current: utc('2024-03-01'), previous: utc('2024-02-01') }])('采用真实UTC日历的$period前期，不沿用缺失更早周期', ({ period, current, previous }) => {
    const next = period === '1w' ? current + 7 * day : utc('2024-04-01')
    const result = calculateClassicSource(frame([bar(current), bar(next)], [source(period, [bar(previous, current - previous)])], '1m', next + minute), pivots(period), calculate)
    expect(result?.series[0]?.points).toEqual([{ openTime: current, value: 40 / 3, confirmedAt: current }])
  })
  it('允许与枢轴周期相同的基础周期；前源不完整或未闭合时不输出', () => {
    const start = utc('2026-10-10')
    const complete = calculateClassicSource(frame([bar(start, day)], [source('1d', [bar(start - day, day)])], '1d', start + minute), pivots(), calculate)
    expect(complete?.series[0]?.points).toHaveLength(1)
    const incomplete = calculateClassicSource(frame([bar(start)], [source('1d', [bar(start - day, day + minute)])], '1m', start + 2 * minute), pivots(), calculate)
    expect(incomplete).toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [] })
  })
  it.each(['loading', 'error'] as const)('枢轴来源%s保留前值及状态', (status) => {
    const start = utc('2026-10-10')
    expect(calculateClassicSource(frame([bar(start)], [source('1d', [bar(start - day, day)], status)], '1m', start + minute), pivots(), calculate))
      .toMatchObject({ status, reason: status === 'loading' ? 'source-pending' : 'source-error' })
  })
  it('前源没有覆盖完整参考周期时留白', () => {
    const start = utc('2026-10-10')
    expect(calculateClassicSource(frame([bar(start)], [source('1d', [bar(start - day, hour)])], '1m', start + minute), pivots(), calculate))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [] })
  })
  it('参考周期尚未结束时不发布未来枢轴', () => {
    const start = utc('2026-10-10')
    expect(calculateClassicSource(frame([bar(start)], [source('1d', [bar(start - day, day)])], '1m', start - 1), pivots(), calculate))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [] })
  })
})
