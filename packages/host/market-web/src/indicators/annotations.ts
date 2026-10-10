/** 按形成时刻和真实基础轴投影有界事件，保留独立线段端点。 */
import type { IndicatorFrame, IndicatorMarker, IndicatorSegment, IndicatorZone } from './types.ts'

/** 公式累计的事件及当前有限价格带快照。 */
export interface FormulaAnnotations {
  readonly markers: readonly IndicatorMarker[]
  readonly segments: readonly IndicatorSegment[]
  readonly zones: readonly IndicatorZone[]
}

/** 可视图形与已确认的有界原始事件，后者用于滚动检查点。 */
export interface AnnotationProjection extends FormulaAnnotations {
  readonly orderedMarkers: readonly IndicatorMarker[]
  readonly orderedSegments: readonly IndicatorSegment[]
}

function retain<Item extends { readonly id: string; readonly confirmedAt: number }>(
  items: readonly Item[], cutoff: number, maxItems: number, valid: (item: Item) => boolean,
): Item[] {
  const accepted = items.filter(item => item.confirmedAt <= cutoff && valid(item))
  return [...new Map(accepted.map(item => [item.id, item])).values()]
    .sort((left, right) => left.confirmedAt - right.confirmedAt).slice(-maxItems)
}

/**
 * 只发布已确认且与可视轴相交的注释，先过滤未确认修订再按id取最后版本。
 * @param frame - 当前真实基础轴及观察时刻。
 * @param annotations - 本轮形成事件和当前价格带快照。
 * @param maxItems - 每类图形及原始事件的保留上限。
 * @returns 有界可视图形及可用于裁剪前缀的已确认事件。
 */
export function projectAnnotations(
  frame: IndicatorFrame, annotations: FormulaAnnotations, maxItems: number,
): AnnotationProjection {
  const start = frame.market.candles.reduce((earliest, candle) => Math.min(earliest, candle.openTime), Infinity)
  const end = frame.market.candles.reduce((latest, candle) => Math.max(latest, candle.closeTime + 1), -Infinity)
  const cutoff = Math.min(frame.now, end)
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const orderedMarkers = retain(annotations.markers, cutoff, maxItems,
    marker => [marker.openTime, marker.value].every(Number.isFinite))
  const orderedSegments = retain(annotations.segments, cutoff, maxItems,
    segment => [segment.from, segment.to, segment.fromValue, segment.toValue].every(Number.isFinite))
  const zones = retain(annotations.zones, cutoff, maxItems,
    zone => zone.updatedAt <= cutoff && [zone.from, zone.to, zone.lower, zone.upper, zone.strength].every(Number.isFinite))
    .filter(zone => zone.from <= end && zone.to >= start)
  return { markers: orderedMarkers.filter(marker => visible.has(marker.openTime)),
    segments: orderedSegments.filter(segment => segment.from <= end && segment.to >= start),
    zones, orderedMarkers, orderedSegments }
}
