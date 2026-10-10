/** 真实高周期经典计算与基础轴可知时刻映射。 */
import type { CandleInterval, MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorDirection, IndicatorFrame, IndicatorInstance, IndicatorKind, IndicatorPoint, IndicatorResult, IndicatorSeries, IndicatorSeriesKey } from './types.ts'

const day = 86_400_000
const intervalOrder: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
type ClassicSource = Extract<IndicatorInstance, { kind: 'mtf-macd' | 'mtf-supertrend' | 'pivots' }>

function empty(instance: ClassicSource, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: instance.kind === 'mtf-macd' ? 'pane' : 'overlay', status, reason,
    series: [], regions: [], candles: [], directions: [], unit: null, anchorTime: null }
}

function previousWindow(time: number, period: '1d' | '1w' | '1M'): { current: number; previous: number } {
  const date = new Date(time)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const midnight = Date.UTC(year, month, date.getUTCDate())
  if (period === '1M') return { current: Date.UTC(year, month, 1), previous: Date.UTC(year, month - 1, 1) }
  if (period === '1w') {
    const current = midnight - (date.getUTCDay() + 6) % 7 * day
    return { current, previous: current - 7 * day }
  }
  return { current: midnight, previous: midnight - day }
}

function pivotSeries(frame: IndicatorFrame, candles: readonly MarketCandle[], period: '1d' | '1w' | '1M'): readonly IndicatorSeries[] {
  const keys: readonly IndicatorSeriesKey[] = ['pivot', 'r1', 's1', 'r2', 's2']
  const values: IndicatorPoint[][] = keys.map(() => [])
  const byOpen = new Map(candles.map(candle => [candle.openTime, candle]))
  for (const candle of frame.market.candles) {
    const window = previousWindow(candle.openTime, period)
    const previous = byOpen.get(window.previous)
    if (previous === undefined || previous.closeTime + 1 !== window.current) continue
    const confirmedAt = window.current
    if (confirmedAt > frame.now) continue
    const pivot = (previous.high + previous.low + previous.close) / 3
    const levels = [pivot, 2 * pivot - previous.low, 2 * pivot - previous.high,
      pivot + previous.high - previous.low, pivot - previous.high + previous.low]
    for (const [index, value] of levels.entries()) {
      (values[index] as IndicatorPoint[]).push({ openTime: candle.openTime, value, confirmedAt })
    }
  }
  return (values[0] as IndicatorPoint[]).length === 0 ? []
    : keys.map((key, index) => ({ key, type: 'line', colorIndex: index, points: values[index] as IndicatorPoint[] }))
}

function mapPoints<Point extends IndicatorPoint | IndicatorDirection>(
  frame: IndicatorFrame, points: readonly Point[], currentSource: MarketCandle | undefined,
): readonly Point[] {
  const output: Point[] = []
  const provisional = currentSource === undefined ? undefined : points.find(point => point.openTime === currentSource.openTime)
  let index = -1
  for (const [position, candle] of frame.market.candles.entries()) {
    while (index + 1 < points.length && (points[index + 1] as Point).confirmedAt <= candle.openTime
      && (points[index + 1] as Point).confirmedAt <= frame.now) index++
    const realtime = position === frame.market.candles.length - 1 && candle.openTime <= frame.now && candle.closeTime >= frame.now
    const point = realtime && provisional !== undefined ? provisional : points[index]
    if (point !== undefined) output.push({ ...point, openTime: candle.openTime })
  }
  return output
}

/**
 * 将真实源周期结果投影到基础轴。
 * @param frame - 真实基础轴与辅助源。
 * @param instance - 已校验指标实例。
 * @param calculate - 保持独立递推检查点的源计算器。
 * @returns 多周期结果；其他种类返回null。
 */
export function calculateClassicSource(
  frame: IndicatorFrame,
  instance: IndicatorInstance,
  calculate: (sourceFrame: IndicatorFrame, normalizedInstance: IndicatorInstance, originalKind: IndicatorKind) => IndicatorResult,
): IndicatorResult | null {
  if (instance.kind !== 'mtf-macd' && instance.kind !== 'mtf-supertrend' && instance.kind !== 'pivots') return null
  const interval = instance.kind === 'pivots' ? instance.parameters.period : instance.parameters.timeframe
  const order = intervalOrder.indexOf(interval) - intervalOrder.indexOf(frame.market.interval)
  if (order < 0 || order === 0 && instance.kind !== 'pivots') return empty(instance, 'unavailable', 'requires-higher-interval')
  const source = frame.sources.find(candidate => candidate.interval === interval)
  if (source === undefined) return empty(instance, 'loading', 'source-pending')
  let result: IndicatorResult
  if (instance.kind === 'pivots') {
    result = { ...empty(instance, 'ready', null), unit: frame.market.contract.quoteAsset,
      series: pivotSeries(frame, source.candles, instance.parameters.period) }
  } else {
    const normalized: IndicatorInstance = instance.kind === 'mtf-macd'
      ? { ...instance, kind: 'macd', parameters: {
        fast: instance.parameters.fast, slow: instance.parameters.slow, signal: instance.parameters.signal,
      } }
      : { ...instance, kind: 'supertrend', parameters: { period: instance.parameters.period, multiplier: instance.parameters.multiplier } }
    const sourceFrame: IndicatorFrame = { ...frame, market: { ...frame.market, interval, candles: source.candles },
      history: [], historyStatus: source.status, historyError: source.error }
    const computed = calculate(sourceFrame, normalized, instance.kind)
    const current = source.candles.find(candle => candle.openTime <= frame.now && candle.closeTime >= frame.now)
    result = { ...computed, kind: instance.kind,
      series: computed.series.map(series => ({ ...series, points: mapPoints(frame, series.points, current) })),
      directions: mapPoints(frame, computed.directions, current) }
  }
  if (source.status === 'loading') return { ...result, status: 'loading', reason: 'source-pending' }
  if (source.status === 'error') return { ...result, status: 'error', reason: 'source-error' }
  const complete = result.series.length > 0 && result.series.every(series =>
    series.points.length === frame.market.candles.length && series.points.length > 0)
  return { ...result, status: complete ? 'ready' : 'warming', reason: complete ? null : 'not-enough-data' }
}
