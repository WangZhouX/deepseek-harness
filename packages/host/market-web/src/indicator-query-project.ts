/** 引擎指标结果到模型查询结果的纯投影。 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { IndicatorFrame, IndicatorInstance, IndicatorResult } from './indicators/types.ts'
import type { IndicatorQueryCollection, IndicatorQueryConfirmation, IndicatorQueryProfile, IndicatorQueryResult } from './indicator-query-types.ts'
import { projectIndicatorQuerySources } from './indicator-query-sources.ts'

function withoutColor<Item extends { readonly colorIndex?: number }>(item: Item): Omit<Item, 'colorIndex'> {
  const { colorIndex: _colorIndex, ...value } = item
  return value
}

function sourceState(result: IndicatorResult, frame: IndicatorFrame): Pick<IndicatorResult, 'status' | 'reason'> {
  switch (frame.market.source.status) {
    case 'ready': return { status: result.status, reason: result.reason }
    case 'loading': return { status: 'loading', reason: 'source-pending' }
    case 'stale':
    case 'error': return { status: 'error', reason: 'source-error' }
    case 'disabled': return { status: 'unavailable', reason: 'unsupported-product' }
    default: return assertNever(frame.market.source.status)
  }
}

/**
 * 保留指标语义、形成时间与真实基础柱状态，并对每类输出独立裁剪。
 * @param result - 纯指标引擎结果。
 * @param instance - 已解析参数的指标实例。
 * @param frame - 本次计算的真实行情和预热历史。
 * @param sampleLimit - 每类集合或每条曲线最多保留的最新条数。
 * @param confirmedOnly - 是否只保留形成时间不晚于 frame.now 的数据。
 * @returns 含实际省略标记的固定字段结果。
 */
export function projectIndicatorQueryResult(
  result: IndicatorResult, instance: IndicatorInstance, frame: IndicatorFrame, sampleLimit: number, confirmedOnly: boolean,
): IndicatorQueryResult {
  const candles = new Map([...frame.history, ...frame.market.candles].map(candle => [candle.openTime, candle]))
  let truncated = false
  const confirmation = (confirmedAt: number, target: number | null): IndicatorQueryConfirmation => {
    const candle = target === null ? undefined : candles.get(target)
    return { confirmed: confirmedAt <= frame.now,
      candleClosed: candle === undefined ? null : candle.closeTime + 1 <= frame.market.updatedAt }
  }
  const overlayClosed = (overlay: IndicatorResult['candles'][number]): boolean | null => {
    const source = frame.sources.find(candidate => candidate.observedAt !== undefined
      && (instance.kind !== 'higher-candles' || candidate.interval === instance.parameters.period)
      && candidate.candles.some(candle => candle.openTime === overlay.candle.openTime && candle.closeTime === overlay.candle.closeTime))
    if (source?.observedAt !== undefined) return overlay.candle.closeTime + 1 <= source.observedAt
    return overlay.candle.closeTime + 1 > frame.market.updatedAt ? false : null
  }
  const collection = <Input, Output>(
    items: readonly Input[], knownAt: (item: Input) => number, project: (item: Input) => Output,
  ): IndicatorQueryCollection<Output> => {
    const eligible = confirmedOnly ? items.filter(item => knownAt(item) <= frame.now) : items
    const omitted = eligible.length > sampleLimit
    truncated ||= omitted
    return { items: eligible.slice(-sampleLimit).map(project), total: eligible.length, truncated: omitted }
  }
  const profile = result.profile
  let projectedProfile: IndicatorQueryProfile | null = null
  if (profile !== undefined && (!confirmedOnly || profile.observedAt <= frame.now)) {
    projectedProfile = { kind: profile.kind, from: profile.from, to: profile.to, observedAt: profile.observedAt, unit: profile.unit,
      ...confirmation(profile.observedAt, null), levels: collection(profile.levels, () => profile.observedAt,
        level => ({ ...withoutColor(level), ...confirmation(profile.observedAt, null) })) }
  }
  const data: IndicatorQueryResult['data'] = {
    series: result.series.map(series => ({ key: series.key, type: series.type,
      points: collection(series.points, point => point.confirmedAt,
        point => ({ ...point, colorIndex: point.colorIndex ?? null, ...confirmation(point.confirmedAt, point.openTime) })) })),
    regions: collection(result.regions, region => region.confirmedAt,
      region => ({ ...region, ...confirmation(region.confirmedAt, region.from) })),
    candles: collection(result.candles, overlay => overlay.confirmedAt,
      overlay => ({ candle: { ...overlay.candle, takerBuyVolume: overlay.candle.takerBuyVolume ?? null,
        takerBuyQuoteVolume: overlay.candle.takerBuyQuoteVolume ?? null }, confirmedAt: overlay.confirmedAt,
      confirmed: overlay.confirmedAt <= frame.now,
      candleClosed: overlayClosed(overlay) })),
    directions: collection(result.directions, direction => direction.confirmedAt,
      direction => ({ ...direction, ...confirmation(direction.confirmedAt, direction.openTime) })),
    markers: collection(result.markers ?? [], marker => marker.confirmedAt,
      marker => ({ ...withoutColor(marker), ...confirmation(marker.confirmedAt, marker.openTime) })),
    segments: collection(result.segments ?? [], segment => segment.confirmedAt,
      segment => ({ ...withoutColor(segment), ...confirmation(segment.confirmedAt, segment.from) })),
    zones: collection(result.zones ?? [], zone => zone.confirmedAt,
      zone => ({ ...withoutColor(zone), ...confirmation(zone.confirmedAt, zone.from) })),
    structure: (result.structure ?? []).map(row => ({ interval: row.interval, status: row.status,
      points: collection(row.points, point => point.confirmedAt,
        point => ({ ...point, ...confirmation(point.confirmedAt, point.openTime) })) })),
    heatmap: result.heatmap === undefined ? null : { mode: result.heatmap.mode, unit: result.heatmap.unit,
      cells: collection(result.heatmap.cells, cell => cell.confirmedAt,
        cell => ({ ...withoutColor(cell), ...confirmation(cell.confirmedAt, cell.from) })) },
    profile: projectedProfile,
    summaries: collection(result.summaries ?? [], summary => summary.observedAt,
      summary => ({ ...summary, ...confirmation(summary.observedAt, null) })),
  }
  return { id: instance.kind, evaluatedAt: frame.now, sources: projectIndicatorQuerySources(instance, frame),
    resolvedParameters: Object.entries<number | string>(instance.parameters).map(([name, value]) => ({ name, value })),
    algorithmVersion: result.algorithmVersion, placement: result.placement, ...sourceState(result, frame),
    unit: result.unit, anchorTime: result.anchorTime, data, truncated }
}
