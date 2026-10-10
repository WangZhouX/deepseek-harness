/** 真实主动买卖成交量差、UTC日累计量差和已确认的价格背离。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { projectAnnotations } from './annotations.ts'
import { discoverPivots } from './newfeatured-pivots.ts'
import type { ConfirmedPivot } from './newfeatured-pivots.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorMarker, IndicatorPoint, IndicatorResult, IndicatorRuntimeConfig, IndicatorSegment } from './types.ts'

type FlowInstance = Extract<IndicatorInstance, { kind: 'futures-net-inflow' | 'cvd-divergence' }>
type CvdInstance = Extract<IndicatorInstance, { kind: 'cvd-divergence' }>
type Incomplete = 'anchor-incomplete' | 'taker-data-missing'
const day = 86_400_000

function empty(frame: IndicatorFrame, instance: FlowInstance, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: 'pane', status, reason,
    series: [], regions: [], candles: [], directions: [],
    unit: instance.kind === 'futures-net-inflow' ? frame.market.contract.quoteAsset : frame.market.contract.baseAsset,
    anchorTime: null, markers: [], segments: [] }
}

function merge(frame: IndicatorFrame, limit: number): readonly MarketCandle[] {
  const rows = new Map([...frame.history, ...frame.market.candles].map(candle => [candle.openTime, candle]))
  return [...rows.values()].sort((left, right) => left.openTime - right.openTime).slice(-limit)
}

function netInflow(frame: IndicatorFrame, instance: FlowInstance, limit: number): IndicatorResult {
  const points: IndicatorPoint[] = []
  let missing = false
  for (const candle of frame.market.candles.slice(-limit)) {
    const buy = candle.takerBuyQuoteVolume
    const total = candle.quoteVolume
    if (buy === null || buy === undefined || total === null) { missing = true; continue }
    points.push({ openTime: candle.openTime, value: buy.value - (total.value - buy.value), confirmedAt: candle.closeTime + 1 })
  }
  const result: IndicatorResult = { ...empty(frame, instance, 'ready', null),
    series: [{ key: 'buy-sell-delta', type: 'histogram', colorIndex: 0, negativeColorIndex: 1, points }] }
  return missing ? { ...result, status: 'unavailable', reason: 'taker-data-missing' } : result
}

function divergence(
  frame: IndicatorFrame, candles: readonly MarketCandle[], instance: CvdInstance,
  cvdValues: ReadonlyMap<number, number>, maximum: number,
): { markers: readonly IndicatorMarker[]; segments: readonly IndicatorSegment[] } {
  const indices = new Map(candles.map((candle, index) => [candle.openTime, index]))
  const confirmationCandles = new Map(candles.map(candle => [candle.closeTime + 1, candle]))
  const previous: Partial<Record<ConfirmedPivot['kind'], ConfirmedPivot>> = {}
  const markers: IndicatorMarker[] = []
  const segments: IndicatorSegment[] = []
  for (const pivot of discoverPivots(candles, instance.parameters.left, instance.parameters.right, frame.now)) {
    const before = previous[pivot.kind]
    previous[pivot.kind] = pivot
    if (before === undefined || Math.floor(before.openTime / day) !== Math.floor(pivot.openTime / day)) continue
    // 已确认分形一定来自本次输入，右确认柱也由同一真实序列提供。
    const separation = (indices.get(pivot.openTime) as number) - (indices.get(before.openTime) as number)
    if (separation < instance.parameters.minSeparation || separation > instance.parameters.maxSeparation) continue
    const first = cvdValues.get(before.openTime)
    const second = cvdValues.get(pivot.openTime)
    if (first === undefined || second === undefined) continue
    const bullish = pivot.kind === 'low' && pivot.value < before.value && second > first
    const bearish = pivot.kind === 'high' && pivot.value > before.value && second < first
    if (!bullish && !bearish) continue
    const confirmation = confirmationCandles.get(pivot.confirmedAt) as MarketCandle
    const event = { id: `cvd-${pivot.kind}-${before.openTime}-${pivot.openTime}`, confirmedAt: pivot.confirmedAt,
      labelKey: bullish ? 'bullish-divergence' as const : 'bearish-divergence' as const,
      direction: bullish ? 'up' as const : 'down' as const, colorIndex: bullish ? 3 : 4 }
    markers.push({ ...event, openTime: confirmation.openTime, value: bullish ? confirmation.low : confirmation.high })
    segments.push({ ...event, from: before.openTime, to: pivot.openTime, fromValue: before.value, toValue: pivot.value })
  }
  const projected = projectAnnotations(frame, { markers, segments, zones: [] }, maximum)
  return { markers: projected.markers, segments: projected.segments }
}

function cumulative(frame: IndicatorFrame, instance: CvdInstance, config: IndicatorRuntimeConfig): IndicatorResult {
  const candles = merge(frame, config.maxCandles)
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const points: IndicatorPoint[] = []
  const deltaPoints: IndicatorPoint[] = []
  const cvdValues = new Map<number, number>()
  let previous: MarketCandle | undefined
  let anchor = -1
  let cumulativeValue = 0
  let incomplete: Incomplete | null = null
  let visibleAnchorMissing = false
  let visibleTakerMissing = false
  let anchorTime: number | null = null
  for (const candle of candles) {
    const nextAnchor = Math.floor(candle.openTime / day) * day
    if (nextAnchor !== anchor) {
      anchor = nextAnchor
      cumulativeValue = 0
      incomplete = candle.openTime === anchor ? null : 'anchor-incomplete'
    } else if (previous?.closeTime !== candle.openTime - 1 && incomplete === null) incomplete = 'anchor-incomplete'
    const buy = candle.takerBuyVolume
    const delta = buy === null || buy === undefined ? null : buy.value - (candle.volume.value - buy.value)
    if (delta === null) incomplete = 'taker-data-missing'
    if (delta !== null && incomplete === null) {
      cumulativeValue += delta
      if (Number.isFinite(cumulativeValue)) cvdValues.set(candle.openTime, cumulativeValue)
      else incomplete = 'anchor-incomplete'
    }
    if (visible.has(candle.openTime)) {
      const confirmedAt = candle.closeTime + 1
      if (delta !== null) deltaPoints.push({ openTime: candle.openTime, value: delta, confirmedAt })
      if (incomplete === null) {
        points.push({ openTime: candle.openTime, value: cumulativeValue, confirmedAt })
        anchorTime = anchor
      } else if (incomplete === 'taker-data-missing') visibleTakerMissing = true
      else visibleAnchorMissing = true
    }
    previous = candle
  }
  const result: IndicatorResult = { ...empty(frame, instance, 'ready', null), anchorTime,
    series: [{ key: 'cvd', type: 'line', colorIndex: 0, points },
      { key: 'delta', type: 'histogram', colorIndex: 1, negativeColorIndex: 2, points: deltaPoints }],
    ...divergence(frame, candles, instance, cvdValues, config.maxRegions) }
  if (visibleTakerMissing) return { ...result, status: 'unavailable', reason: 'taker-data-missing' }
  if (visibleAnchorMissing) {
    if (frame.historyStatus === 'loading') return { ...result, status: 'loading', reason: 'source-pending' }
    if (frame.historyStatus === 'error') return { ...result, status: 'error', reason: 'source-error' }
    return { ...result, status: 'warming', reason: 'anchor-incomplete' }
  }
  return result
}

/**
 * 计算公开USDⓈ-M的主动买卖成交额差或UTC日CVD；不将成交额差解释为账户充提资金。
 * @param frame - 当前真实K线、独立历史前缀及观察时刻。
 * @param instance - 已校验的显示和公式参数。
 * @param config - 明确的K线与图形保留上限。
 * @returns 本模块指标结果；非本模块指标返回null。缺日锚、缺主动量和不支持产品分别给出原因。
 */
export function calculateFeaturedFlow(
  frame: IndicatorFrame, instance: IndicatorInstance, config: IndicatorRuntimeConfig,
): IndicatorResult | null {
  if (instance.kind !== 'futures-net-inflow' && instance.kind !== 'cvd-divergence') return null
  if (frame.market.product !== 'usdm') return empty(frame, instance, 'unavailable', 'unsupported-product')
  if (instance.kind === 'cvd-divergence' && ['3d', '1w', '1M'].includes(frame.market.interval)) {
    return empty(frame, instance, 'unavailable', 'unsupported-interval')
  }
  if (frame.market.candles.length === 0) return empty(frame, instance, 'warming', 'not-enough-data')
  return instance.kind === 'futures-net-inflow' ? netInflow(frame, instance, config.maxCandles) : cumulative(frame, instance, config)
}
