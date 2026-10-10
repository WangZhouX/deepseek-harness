/** 特色真实周期的完整前值与已确认结构投影。 */
import { describe, expect, it, vi } from 'vitest'
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateFeaturedSource } from '../src/indicators/featured-source.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorKind, IndicatorMarker, IndicatorResult, IndicatorSource } from '../src/indicators/types.ts'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`)
const style = { visible: true, colors: ['#112233', '#445566'], lineWidth: 1 as const }
function bar(openTime: number, duration = minute): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 10, high: 20, low: 5, close: 15,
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
const levels = (period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance => ({ ...style, kind: 'key-levels', parameters: { period } })
const structure: IndicatorInstance = { ...style, kind: 'multi-timeframe-structure',
  parameters: { period1: '1h', period2: '4h', period3: '1d', left: 3, right: 3 } }
function marker(openTime: number, confirmedAt: number, direction: IndicatorMarker['direction']): IndicatorMarker {
  return { id: String(openTime), openTime, value: 15, confirmedAt, labelKey: `dow-${direction}`, direction, colorIndex: 0 }
}
function calculator(markers: readonly IndicatorMarker[] = []) {
  return vi.fn((_input: IndicatorFrame, instance: IndicatorInstance, _originalKind: IndicatorKind): IndicatorResult => ({
    algorithmVersion: 1, kind: instance.kind, placement: 'overlay', status: 'ready', reason: null,
    series: [], directions: [], regions: [], candles: [], unit: null, anchorTime: null, markers,
  }))
}

describe('真实周期关键水平线', () => {
  it('非本模块指标交由其他计算器', () => {
    expect(calculateFeaturedSource(frame([]), { ...style, kind: 'volume', parameters: {} }, calculator())).toBeNull()
  })
  it('缺源等待，低于基础周期的关键位不可用', () => {
    expect(calculateFeaturedSource(frame([]), levels(), calculator())).toMatchObject({ status: 'loading', reason: 'source-pending' })
    expect(calculateFeaturedSource(frame([], [], '1w'), levels(), calculator())).toMatchObject({ status: 'unavailable', reason: 'requires-higher-interval' })
  })
  it('四条线只取完整前期高低收与HLC中点，颜色和确认时刻固定', () => {
    const start = utc('2026-10-10')
    const result = calculateFeaturedSource(frame([bar(start), bar(start + minute)],
      [source('1d', [bar(start - day, day), { ...bar(start, day), high: 900 }])], '1m', start + 2 * minute), levels(), calculator())
    expect(result).toMatchObject({ kind: 'key-levels', placement: 'overlay', status: 'ready', unit: 'USDT' })
    expect(result?.series.map(item => [item.key, item.colorIndex])).toEqual([['high', 0], ['low', 1], ['previous-close', 2], ['pivot', 3]])
    expect(result?.series.map(item => item.points.map(point => point.value))).toEqual([[20, 20], [5, 5], [15, 15], [40 / 3, 40 / 3]])
    expect(result?.series[0]?.points[0]).toEqual({ openTime: start, value: 20, confirmedAt: start })
  })
  it.each([{ period: '1w' as const, previous: utc('2026-09-28'), current: utc('2026-10-05'), next: utc('2026-10-12') },
    { period: '1M' as const, previous: utc('2024-02-01'), current: utc('2024-03-01'), next: utc('2024-04-01') }])
  ('真实UTC周月边界不跨缺失期沿用：$period', ({ period, previous, current, next }) => {
    const input = frame([bar(current), bar(next)], [source(period, [bar(previous, current - previous)])], period, next + day)
    const result = calculateFeaturedSource(input, levels(period), calculator())
    expect(result?.series[0]?.points).toEqual([{ openTime: current, value: 20, confirmedAt: current }])
    expect(result?.status).toBe('warming')
  })
  it.each([hour, day + minute])('前周期不完整时留白：%s', (duration) => {
    const start = utc('2026-10-10')
    expect(calculateFeaturedSource(frame([bar(start)], [source('1d', [bar(start - day, duration)])], '1m', start + minute), levels(), calculator()))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [] })
  })
  it('尚未到达当前UTC周期时不输出未来前值', () => {
    const start = utc('2026-10-10')
    expect(calculateFeaturedSource(frame([bar(start)], [source('1d', [bar(start - day, day)])], '1m', start - 1), levels(), calculator()))
      .toMatchObject({ status: 'warming', series: [] })
  })
  it.each(['loading', 'error'] as const)('来源%s仍保留已取得前值并明确状态', (status) => {
    const start = utc('2026-10-10')
    const result = calculateFeaturedSource(frame([bar(start)], [source('1d', [bar(start - day, day)], status)], '1m', start + minute), levels(), calculator())
    expect(result).toMatchObject({ status, reason: status === 'loading' ? 'source-pending' : 'source-error' })
    expect(result?.series[0]?.points).toHaveLength(1)
  })
})

describe('多周期已确认结构', () => {
  it('缺源仍返回三个独立等待行', () => {
    expect(calculateFeaturedSource(frame([bar(hour)]), structure, calculator())).toMatchObject({ status: 'loading', reason: 'source-pending',
      structure: ['1h', '4h', '1d'].map(interval => ({ interval, status: 'loading', points: [] })) })
  })
  it('真实源逐一归一为Dow，保持各源周期和代次，不使用基础预热', () => {
    const sources = [source('1h', [bar(0, hour)]), source('4h', [bar(0, 4 * hour)]), source('1d', [bar(0, day)])]
    const compute = calculator([marker(0, hour, 'up')])
    const input = frame([bar(2 * day)], sources)
    const result = calculateFeaturedSource(input, structure, compute)
    expect(compute).toHaveBeenCalledTimes(3)
    for (const [index, call] of compute.mock.calls.entries()) {
      expect(call[0]).toMatchObject({ market: { interval: sources[index]!.interval, candles: sources[index]!.candles },
        history: [], historyStatus: 'ready', sources, generation: 7 })
      expect(call[1]).toEqual({ ...style, kind: 'dow', parameters: { left: 3, right: 3 } })
      expect(call[2]).toBe('multi-timeframe-structure')
    }
    expect(result).toMatchObject({ status: 'ready', series: [], unit: null })
  })
  it('历史按基础开盘时刻投影，来源未确认结构不能回写过去', () => {
    const compute = calculator([marker(0, hour, 'up'), marker(hour, 2 * hour, 'down'), marker(2 * hour, 3 * hour, 'neutral')])
    const result = calculateFeaturedSource(frame([bar(hour - minute), bar(hour), bar(2 * hour), bar(3 * hour)],
      ['1h', '4h', '1d'].map(interval => source(interval as CandleInterval, [bar(0)]))), structure, compute)
    expect(result?.structure?.[0]?.points).toEqual([
      { openTime: hour, trend: 'up', confirmedAt: hour }, { openTime: 2 * hour, trend: 'down', confirmedAt: 2 * hour },
      { openTime: 3 * hour, trend: 'neutral', confirmedAt: 3 * hour },
    ])
    expect(result?.status).toBe('ready')
  })
  it('当前大周期基础柱可显示已闭合小周期的新结构，绝不使用未来确认', () => {
    const compute = calculator([marker(0, hour, 'up'), marker(hour, 2 * hour, 'down'), marker(2 * hour, 3 * hour, 'neutral')])
    const sources = ['1h', '4h', '1d'].map(interval => source(interval as CandleInterval, [bar(0)]))
    const result = calculateFeaturedSource(frame([bar(0, 4 * hour)], sources, '4h', 2 * hour + minute), structure, compute)
    expect(result?.structure?.[0]?.points).toEqual([{ openTime: 0, trend: 'down', confirmedAt: 2 * hour }])
    const historical = calculateFeaturedSource(frame([bar(0, 4 * hour)], sources, '4h', 5 * hour), structure, compute)
    expect(historical?.structure?.[0]?.points).toEqual([])
  })
  it('每行独立状态，整体错误优先，既有确认点保留', () => {
    const sources = [source('1h', [bar(0)], 'error'), source('4h', [bar(0)], 'loading'), source('1d', [])]
    const compute = calculator([marker(0, hour, 'up')])
    const result = calculateFeaturedSource(frame([bar(day)], sources), structure, compute)
    expect(result).toMatchObject({ status: 'error', reason: 'source-error' })
    expect(result?.structure?.map(row => row.status)).toEqual(['error', 'loading', 'ready'])
    expect(result?.structure?.[0]?.points).toHaveLength(1)
  })
  it('Dow尚无已确认结构时明确预热，不假造中性状态', () => {
    const sources = ['1h', '4h', '1d'].map(interval => source(interval as CandleInterval, []))
    const compute = calculator()
    expect(calculateFeaturedSource(frame([], sources), structure, compute)?.status).toBe('warming')
    expect(calculateFeaturedSource(frame([bar(day)], sources), structure, compute)).toMatchObject({ status: 'warming', reason: 'not-enough-data',
      structure: sources.map(item => ({ interval: item.interval, status: 'warming', points: [] })) })
  })
  it('相同确认时刻按真实来源柱排序，无结构事件的结果保持预热', () => {
    const sources = ['1h', '4h', '1d'].map(interval => source(interval as CandleInterval, []))
    const compute = calculator([marker(hour, 2 * hour, 'down'), marker(0, 2 * hour, 'up'),
      { ...marker(2 * hour, 2 * hour, 'up'), labelKey: 'buy' }])
    const result = calculateFeaturedSource(frame([bar(2 * hour)], sources), structure, compute)
    expect(result?.structure?.[0]?.points).toEqual([{ openTime: 2 * hour, trend: 'down', confirmedAt: 2 * hour }])
    const empty = (_input: IndicatorFrame, instance: IndicatorInstance): IndicatorResult => ({
      algorithmVersion: 1, kind: instance.kind, placement: 'overlay', status: 'warming', reason: 'not-enough-data',
      series: [], directions: [], regions: [], candles: [], unit: null, anchorTime: null,
    })
    expect(calculateFeaturedSource(frame([bar(day)], sources), structure, empty)).toMatchObject({ status: 'warming' })
  })
})
