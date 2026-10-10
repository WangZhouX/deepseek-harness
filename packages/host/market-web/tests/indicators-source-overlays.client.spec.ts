/** 真实高周期来源的日历边界、前值生效时刻与暂定蜡烛回归。 */
import { describe, expect, it } from 'vitest'
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateSourceOverlay } from '../src/indicators/source-overlays.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorSource } from '../src/indicators/types.ts'

const minute = 60_000
const day = 24 * 60 * minute
const style = { visible: true, colors: ['#fff', '#000'], lineWidth: 1 as const }
const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`)

function candle(openTime: number, duration = minute, high = 20, low = 5): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 10, high, low, close: 15,
    volume: { value: 2, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }
}

function source(interval: CandleInterval, candles: readonly MarketCandle[], status: IndicatorSource['status'] = 'ready'): IndicatorSource {
  return { interval, candles, status, error: status === 'error' ? '来源失败' : null }
}

function frame(candles: readonly MarketCandle[], sources: readonly IndicatorSource[] = [], interval: CandleInterval = '1m', now = utc('2026-12-01')): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval, contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: now, error: null }, candles, updatedAt: now },
  history: [], historyStatus: 'ready', historyError: null, sources, now, generation: 1 }
}

function previous(period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance {
  return { ...style, kind: 'previous-levels', parameters: { period } }
}

function higher(period: CandleInterval = '1d'): IndicatorInstance {
  return { ...style, kind: 'higher-candles', parameters: { period } }
}

describe('真实高周期叠加', () => {
  it('只处理前高前低和高周期K线', () => {
    expect(calculateSourceOverlay(frame([]), { ...style, kind: 'volume', parameters: {} })).toBeNull()
  })

  it.each([previous(), higher()])('缺失或加载中的对应源保留等待状态：$kind', (instance) => {
    expect(calculateSourceOverlay(frame([]), instance)).toEqual({ algorithmVersion: 1, kind: instance.kind, placement: 'overlay',
      status: 'loading', reason: 'source-pending', series: [], regions: [], candles: [], directions: [], unit: null, anchorTime: null })
    expect(calculateSourceOverlay(frame([], [source('1w', []), source('1d', [], 'loading')]), instance)).toMatchObject({
      status: 'loading', reason: 'source-pending', series: [], candles: [] })
  })

  it.each([previous(), higher()])('对应源失败保留失败状态：$kind', (instance) => {
    expect(calculateSourceOverlay(frame([], [source('1d', [], 'error')]), instance)).toMatchObject({
      status: 'error', reason: 'source-error', series: [], candles: [] })
  })

  it.each([
    { status: 'loading' as const, reason: 'source-pending' },
    { status: 'error' as const, reason: 'source-error' },
  ])('前高前低来源为$status时仍保留已取得的前值', ({ status, reason }) => {
    const start = utc('2026-10-01')
    const prior = candle(start - day, day, 31, 6)
    const result = calculateSourceOverlay(frame([candle(start)], [source('1d', [prior], status)]), previous())
    expect(result).toMatchObject({ status, reason })
    expect(result?.series).toEqual([
      { key: 'high', type: 'line', colorIndex: 0, points: [{ openTime: start, value: 31, confirmedAt: start }] },
      { key: 'low', type: 'line', colorIndex: 1, points: [{ openTime: start, value: 6, confirmedAt: start }] },
    ])
  })

  it.each([
    { status: 'loading' as const, reason: 'source-pending' },
    { status: 'error' as const, reason: 'source-error' },
  ])('高周期来源为$status时仍保留已取得的真实OHLC', ({ status, reason }) => {
    const start = utc('2026-10-01')
    const retained = candle(start, day, 31, 6)
    const result = calculateSourceOverlay(frame([candle(start)], [source('1d', [retained], status)], '1m', start + minute), higher())
    expect(result).toMatchObject({ status, reason, series: [] })
    expect(result?.candles).toEqual([{ candle: retained, confirmedAt: start + day }])
  })

  it.each([
    { instance: higher('1d'), interval: '1d' as const },
    { instance: higher('1h'), interval: '1d' as const },
    { instance: previous('1d'), interval: '3d' as const },
    { instance: previous('1w'), interval: '1M' as const },
  ])('错误大小关系直接提示改选：$instance.kind / $interval', ({ instance, interval }) => {
    expect(calculateSourceOverlay(frame([], [], interval), instance)).toMatchObject({
      status: 'unavailable', reason: 'requires-higher-interval', series: [], candles: [] })
  })

  it.each([previous(), higher()])('已完成加载但无数据时留白并提示不足：$kind', (instance) => {
    expect(calculateSourceOverlay(frame([], [source('1d', [])]), instance)).toMatchObject({
      status: 'warming', reason: 'not-enough-data', series: [], candles: [] })
  })

  it('跨UTC日才使用前日H/L，前值确认不推迟到当前显示柱收盘', () => {
    const before = utc('2026-09-29')
    const today = utc('2026-09-30')
    const tomorrow = utc('2026-10-01')
    const input = frame([candle(before), candle(tomorrow - minute), candle(tomorrow), candle(tomorrow + minute)],
      [source('1d', [candle(before, day, 12, 3), candle(today, day, 30, 7), candle(tomorrow, day, 100, 1)])])
    const result = calculateSourceOverlay({ ...input, history: [candle(today)] }, previous())
    expect(result).toMatchObject({ algorithmVersion: 1, placement: 'overlay', status: 'ready', reason: null,
      regions: [], candles: [], directions: [], unit: null, anchorTime: null })
    expect(result?.series).toEqual([
      { key: 'high', type: 'line', colorIndex: 0, points: [
        { openTime: tomorrow - minute, value: 12, confirmedAt: today },
        { openTime: tomorrow, value: 30, confirmedAt: tomorrow },
        { openTime: tomorrow + minute, value: 30, confirmedAt: tomorrow },
      ] },
      { key: 'low', type: 'line', colorIndex: 1, points: [
        { openTime: tomorrow - minute, value: 3, confirmedAt: today },
        { openTime: tomorrow, value: 7, confirmedAt: tomorrow },
        { openTime: tomorrow + minute, value: 7, confirmedAt: tomorrow },
      ] },
    ])
  })

  it('前高前低允许显示周期与参考周期相同', () => {
    const start = utc('2026-10-01')
    const result = calculateSourceOverlay(frame([candle(start, day)], [source('1d', [candle(start - day, day, 31, 6)])], '1d'), previous())
    expect(result?.series[0]?.points).toEqual([{ openTime: start, value: 31, confirmedAt: start }])
  })

  it('每周从UTC周一生效，缺失前一周时不沿用更早的周', () => {
    const prior = utc('2026-09-21')
    const monday = utc('2026-09-28')
    const nextMonday = utc('2026-10-05')
    const result = calculateSourceOverlay(frame([candle(monday - minute), candle(monday), candle(nextMonday)],
      [source('1w', [candle(prior, 7 * day, 40, 4)])]), previous('1w'))
    expect(result?.series[0]?.points).toEqual([{ openTime: monday, value: 40, confirmedAt: monday }])
  })

  it('自然月使用真实日历长度，闰年二月直到三月一日才成为前月', () => {
    const january = utc('2024-01-01')
    const february = utc('2024-02-01')
    const march = utc('2024-03-01')
    const result = calculateSourceOverlay(frame([candle(march - minute), candle(march)], [source('1M', [
      candle(january, february - january, 50, 2), candle(february, march - february, 60, 6),
    ])]), previous('1M'))
    expect(result?.series[0]?.points).toEqual([
      { openTime: march - minute, value: 50, confirmedAt: february },
      { openTime: march, value: 60, confirmedAt: march },
    ])
  })

  it('未确认的前源不发布为已完成前值', () => {
    const start = utc('2026-10-01')
    const prior = { ...candle(start - day, day), closeTime: start + 2 * minute - 1 }
    const result = calculateSourceOverlay(frame([candle(start)], [source('1d', [prior])], '1m', start + minute), previous())
    expect(result).toMatchObject({ status: 'warming', reason: 'not-enough-data', series: [] })
  })

  it('确认较晚的来源不向其可知时刻之前回填', () => {
    const start = utc('2026-10-01')
    const prior = { ...candle(start - day, day, 70, 2), closeTime: start + 2 * minute - 1 }
    const result = calculateSourceOverlay(frame([candle(start), candle(start + 3 * minute)], [source('1d', [prior])]), previous())
    expect(result?.series[0]?.points).toEqual([{ openTime: start + 3 * minute, value: 70, confirmedAt: start + 2 * minute }])
  })

  it('高周期按真实源开盘时间回画OHLC并保留当前未收盘源', () => {
    const start = utc('2026-10-01')
    const previousCandle = candle(start - day, day, 45, 2)
    const currentCandle = candle(start, day, 80, 3)
    const input = frame([candle(start + minute)], [source('1h', [candle(start)]), source('1d', [previousCandle, currentCandle])], '1m', start + 2 * minute)
    const result = calculateSourceOverlay(input, higher())
    expect(result).toEqual({ algorithmVersion: 1, kind: 'higher-candles', placement: 'overlay', status: 'ready', reason: null,
      series: [], regions: [], candles: [
        { candle: previousCandle, confirmedAt: start }, { candle: currentCandle, confirmedAt: start + day },
      ], directions: [], unit: null, anchorTime: null })
    expect(result?.candles[1]?.candle).toBe(currentCandle)
    expect(result?.candles[1]?.confirmedAt).toBeGreaterThan(input.now)
  })

  it('自然月源严格高于周显示周期并保留源的实际结束时间', () => {
    const start = utc('2026-02-01')
    const end = utc('2026-03-01')
    const monthly = candle(start, end - start)
    expect(calculateSourceOverlay(frame([candle(start)], [source('1M', [monthly])], '1w'), higher('1M'))?.candles)
      .toEqual([{ candle: monthly, confirmedAt: end }])
  })
})
