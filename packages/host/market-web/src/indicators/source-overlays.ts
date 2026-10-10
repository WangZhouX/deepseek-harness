/** 前高前低和真实高周期K线的纯计算。 */
import type { CandleInterval, MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorFrame, IndicatorInstance, IndicatorPoint, IndicatorResult, IndicatorSeries } from './types.ts'

const day = 86_400_000
const intervalOrder: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
type SourceKind = 'previous-levels' | 'higher-candles'
type PreviousPeriod = '1d' | '1w' | '1M'

function emptyResult(kind: SourceKind, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind, placement: 'overlay', status, reason,
    series: [], regions: [], candles: [], directions: [], unit: null, anchorTime: null }
}

function previousWindow(time: number, period: PreviousPeriod): { current: number; previous: number } {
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

function previousSeries(frame: IndicatorFrame, candles: readonly MarketCandle[], period: PreviousPeriod): readonly IndicatorSeries[] {
  const byOpenTime = new Map(candles.map(candle => [candle.openTime, candle]))
  const high: IndicatorPoint[] = []
  const low: IndicatorPoint[] = []
  for (const candle of frame.market.candles) {
    const window = previousWindow(candle.openTime, period)
    const previous = byOpenTime.get(window.previous)
    if (!previous) continue
    const confirmedAt = Math.max(window.current, previous.closeTime + 1)
    if (confirmedAt > frame.now || confirmedAt > candle.openTime) continue
    high.push({ openTime: candle.openTime, value: previous.high, confirmedAt })
    low.push({ openTime: candle.openTime, value: previous.low, confirmedAt })
  }
  if (high.length === 0) return []
  return [{ key: 'high', type: 'line', colorIndex: 0, points: high }, { key: 'low', type: 'line', colorIndex: 1, points: low }]
}

/**
 * 计算真实高周期来源叠加；刷新和失败时保留已有图形及来源状态，其他种类交由其所属计算器。
 * @param frame - 当前显示时间轴与辅助来源。
 * @param instance - 已校验的指标配置。
 * @returns 完整叠加结果，其他种类返回null。
 */
export function calculateSourceOverlay(frame: IndicatorFrame, instance: IndicatorInstance): IndicatorResult | null {
  if (instance.kind !== 'previous-levels' && instance.kind !== 'higher-candles') return null
  const sourceOrder = intervalOrder.indexOf(instance.parameters.period)
  const displayOrder = intervalOrder.indexOf(frame.market.interval)
  if (sourceOrder < displayOrder || (instance.kind === 'higher-candles' && sourceOrder === displayOrder)) {
    return emptyResult(instance.kind, 'unavailable', 'requires-higher-interval')
  }
  const source = frame.sources.find(candidate => candidate.interval === instance.parameters.period)
  if (!source) return emptyResult(instance.kind, 'loading', 'source-pending')
  const series = instance.kind === 'previous-levels' ? previousSeries(frame, source.candles, instance.parameters.period) : []
  const candles = instance.kind === 'higher-candles' ? source.candles.map(candle => ({ candle, confirmedAt: candle.closeTime + 1 })) : []
  const result: IndicatorResult = { ...emptyResult(instance.kind, 'ready', null), series, candles }
  if (source.status === 'loading') return { ...result, status: 'loading', reason: 'source-pending' }
  if (source.status === 'error') return { ...result, status: 'error', reason: 'source-error' }
  if (series.length === 0 && candles.length === 0) return { ...result, status: 'warming', reason: 'not-enough-data' }
  return result
}
