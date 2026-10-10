/** 前期真实水平线与独立来源结构的基础轴投影。 */
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'
import type {
  IndicatorFrame, IndicatorInstance, IndicatorKind, IndicatorMarker, IndicatorPoint, IndicatorResult, IndicatorSeriesKey,
  IndicatorStructurePoint, IndicatorStructureRow,
} from './types.ts'

const day = 86_400_000
const intervalOrder: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
type FeaturedSource = Extract<IndicatorInstance, { kind: 'key-levels' | 'multi-timeframe-structure' }>
type Calculate = (sourceFrame: IndicatorFrame, normalizedInstance: IndicatorInstance, originalKind: IndicatorKind) => IndicatorResult

function empty(instance: FeaturedSource, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: 'overlay', status, reason,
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

function keyLevels(frame: IndicatorFrame, instance: Extract<FeaturedSource, { kind: 'key-levels' }>): IndicatorResult {
  if (intervalOrder.indexOf(instance.parameters.period) < intervalOrder.indexOf(frame.market.interval)) {
    return empty(instance, 'unavailable', 'requires-higher-interval')
  }
  const source = frame.sources.find(candidate => candidate.interval === instance.parameters.period)
  if (source === undefined) return empty(instance, 'loading', 'source-pending')
  const keys: readonly IndicatorSeriesKey[] = ['high', 'low', 'previous-close', 'pivot']
  const points: IndicatorPoint[][] = keys.map(() => [])
  const byOpen = new Map(source.candles.map(candle => [candle.openTime, candle]))
  for (const candle of frame.market.candles) {
    const window = previousWindow(candle.openTime, instance.parameters.period)
    const previous = byOpen.get(window.previous)
    if (previous === undefined || previous.closeTime + 1 !== window.current || window.current > frame.now) continue
    const values = [previous.high, previous.low, previous.close, (previous.high + previous.low + previous.close) / 3]
    for (const [index, value] of values.entries()) {
      (points[index] as IndicatorPoint[]).push({ openTime: candle.openTime, value, confirmedAt: window.current })
    }
  }
  const complete = (points[0] as IndicatorPoint[]).length > 0 && (points[0] as IndicatorPoint[]).length === frame.market.candles.length
  const result: IndicatorResult = { ...empty(instance, complete ? 'ready' : 'warming', complete ? null : 'not-enough-data'),
    unit: frame.market.contract.quoteAsset, series: (points[0] as IndicatorPoint[]).length === 0 ? []
      : keys.map((key, colorIndex) => ({ key, colorIndex, type: 'line', points: points[colorIndex] as IndicatorPoint[] })) }
  if (source.status === 'loading') return { ...result, status: 'loading', reason: 'source-pending' }
  if (source.status === 'error') return { ...result, status: 'error', reason: 'source-error' }
  return result
}

function projectStructure(frame: IndicatorFrame, markers: readonly IndicatorMarker[]): readonly IndicatorStructurePoint[] {
  const known = markers.filter(marker => marker.labelKey === 'dow-up' || marker.labelKey === 'dow-down' || marker.labelKey === 'dow-neutral')
    .sort((left, right) => left.confirmedAt - right.confirmedAt || left.openTime - right.openTime)
  const output: IndicatorStructurePoint[] = []
  let index = -1
  for (const [position, candle] of frame.market.candles.entries()) {
    const realtime = position === frame.market.candles.length - 1 && candle.openTime <= frame.now && candle.closeTime >= frame.now
    const cutoff = realtime ? frame.now : Math.min(candle.openTime, frame.now)
    while (index + 1 < known.length && (known[index + 1] as IndicatorMarker).confirmedAt <= cutoff) index++
    const marker = known[index]
    if (marker !== undefined) output.push({ openTime: candle.openTime, trend: marker.direction, confirmedAt: marker.confirmedAt })
  }
  return output
}

function structureRow(
  frame: IndicatorFrame, instance: Extract<FeaturedSource, { kind: 'multi-timeframe-structure' }>,
  interval: CandleInterval, calculate: Calculate,
): IndicatorStructureRow {
  const source = frame.sources.find(candidate => candidate.interval === interval)
  if (source === undefined) return { interval, status: 'loading', points: [] }
  const normalized: IndicatorInstance = { ...instance, kind: 'dow', parameters: { left: instance.parameters.left, right: instance.parameters.right } }
  const sourceFrame: IndicatorFrame = { ...frame, market: { ...frame.market, interval, candles: source.candles },
    history: [], historyStatus: source.status, historyError: source.error }
  const computed = calculate(sourceFrame, normalized, instance.kind)
  const points = projectStructure(frame, computed.markers ?? [])
  const latest = frame.market.candles.at(-1)?.openTime
  return { interval, points, status: source.status !== 'ready' ? source.status
    : latest !== undefined && points.at(-1)?.openTime === latest ? 'ready' : 'warming' }
}

/**
 * 计算真实前期水平线或多周期结构。
 * @param frame - 基础时间轴及真实来源。
 * @param instance - 已校验指标配置。
 * @param calculate - 保持各来源独立状态的计算器。
 * @returns 本模块结果；其他种类返回null。
 */
export function calculateFeaturedSource(
  frame: IndicatorFrame, instance: IndicatorInstance,
  calculate: Calculate,
): IndicatorResult | null {
  if (instance.kind === 'key-levels') return keyLevels(frame, instance)
  if (instance.kind !== 'multi-timeframe-structure') return null
  const { period1, period2, period3 } = instance.parameters
  const structure = [period1, period2, period3].map(interval => structureRow(frame, instance, interval, calculate))
  const status = structure.some(row => row.status === 'error') ? 'error'
    : structure.some(row => row.status === 'loading') ? 'loading'
      : structure.some(row => row.status === 'warming') ? 'warming' : 'ready'
  const reason = status === 'error' ? 'source-error' : status === 'loading' ? 'source-pending' : status === 'warming' ? 'not-enough-data' : null
  return { ...empty(instance, status, reason), structure }
}
