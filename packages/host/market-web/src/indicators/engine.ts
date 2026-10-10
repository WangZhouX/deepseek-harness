/** 无DOM的指标计算入口；滚动窗口之前保留递推快照和固定OBV锚点。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepClassic } from './classic.ts'
import { stepSmoothing } from './classic-smoothing.ts'
import { stepMomentum } from './classic-momentum.ts'
import { stepAdvanced } from './classic-advanced.ts'
import { calculateClassicSource } from './classic-source.ts'
import { stepFeaturedTrend } from './featured-trend.ts'
import { stepFeaturedStructure } from './newfeatured-structure.ts'
import { calculateFeaturedBasic } from './featured-basic.ts'
import { calculateFeaturedSource } from './featured-source.ts'
import { calculateFeaturedFlow } from './featured-flow.ts'
import { calculateFreeTrades } from './free-trades.ts'
import { calculateFreeReference } from './free-reference.ts'
import { calculateFreeBook } from './free-book.ts'
import { stepTrend } from './trend.ts'
import { stepAnchored } from './anchored.ts'
import { calculateSourceOverlay } from './source-overlays.ts'
import type { FormulaSample, FormulaState, RawFormulaSample } from './runtime-types.ts'
import { indicatorMetadata } from './metadata.ts'
import { projectIchimoku } from './ichimoku-projection.ts'
import { projectAnnotations } from './annotations.ts'
import type { FormulaAnnotations } from './annotations.ts'
import type {
  IndicatorDirection, IndicatorFrame, IndicatorInstance, IndicatorKind, IndicatorPoint, IndicatorResult,
  IndicatorRuntimeConfig, IndicatorSeries, IndicatorSeriesKey,
} from './types.ts'

interface Context {
  readonly signature: string
  readonly candles: readonly MarketCandle[]
  readonly before: FormulaState
  readonly previous: MarketCandle | null
  readonly previousSample: FormulaSample | null
  readonly origin: number | null
  readonly originState: FormulaState
  readonly anchor: MarketCandle | null
  readonly mature: boolean
  readonly projectionPrefix: readonly RawFormulaSample[]
  readonly annotationPrefix: Pick<FormulaAnnotations, 'markers' | 'segments'>
}

const empty: FormulaState = { windows: {}, values: {}, counts: {} }
const noAnnotations: Pick<FormulaAnnotations, 'markers' | 'segments'> = { markers: [], segments: [] }
const gapKinds = new Set<IndicatorKind>(['ut-bot', 'alphatrend', 'halftrend', 'pivot-supertrend', 'support-resistance',
  'indicator-divergence', 'trendline-breakout', 'dow', 'sweep-reversal'])

function resultBase(instance: IndicatorInstance, frame: IndicatorFrame): IndicatorResult {
  const definition = indicatorMetadata[instance.kind]
  const unit = definition.unit === 'volume' ? frame.market.candles[0]?.volume.unit ?? null
    : definition.unit === 'none' ? null : frame.market.contract.quoteAsset
  return { algorithmVersion: 1, kind: instance.kind, placement: definition.placement, status: 'warming', reason: 'not-enough-data',
    series: [], regions: [], candles: [], directions: [], unit, anchorTime: null }
}

function mergeCandles(...groups: readonly (readonly MarketCandle[])[]): MarketCandle[] {
  const candles = new Map<number, MarketCandle>()
  for (const group of groups) for (const candle of group) candles.set(candle.openTime, candle)
  return [...candles.values()].sort((left, right) => left.openTime - right.openTime)
}

function reverseObv(
  candles: readonly MarketCandle[], reference: MarketCandle, value: number,
): { readonly candles: readonly MarketCandle[]; readonly before: FormulaState } {
  const index = candles.findIndex(candle => candle.openTime === reference.openTime)
  let initial = value
  let start = index
  for (let position = index; position > 0; position--) {
    const current = candles[position] as MarketCandle
    const previous = candles[position - 1] as MarketCandle
    if (previous.closeTime + 1 !== current.openTime) break
    initial -= Math.sign(current.close - previous.close) * current.volume.value
    start = position - 1
  }
  return { candles: candles.slice(start), before: { ...empty, values: { obv: initial } } }
}

function prepareContext(instance: IndicatorInstance, frame: IndicatorFrame, cached: Context | undefined, fixedSeed: boolean): Context {
  const signature = JSON.stringify(instance.parameters)
  const existing = cached?.signature === signature ? cached : undefined
  let incoming = mergeCandles(frame.history, frame.market.candles)
  const fixedOrigin = existing?.origin
  if (fixedSeed && existing?.mature === true && fixedOrigin !== null && fixedOrigin !== undefined) {
    incoming = incoming.filter(candle => candle.openTime >= fixedOrigin)
  }
  const first = incoming[0]
  if (existing === undefined || existing.origin === null) {
    return { signature, candles: incoming, before: empty, previous: null, previousSample: null,
      origin: first?.openTime ?? null, originState: empty,
      anchor: instance.kind === 'obv' ? first ?? null : null, mature: false, projectionPrefix: [], annotationPrefix: noAnnotations }
  }
  const prepend = first !== undefined && first.openTime < existing.origin
  if (prepend) {
    let candles: readonly MarketCandle[] = mergeCandles(existing.previous === null ? [] : [existing.previous], existing.candles, incoming)
    let before = empty
    if (instance.kind === 'obv') {
      const anchor = existing.anchor as MarketCandle
      const anchorPresent = candles.some(candle => candle.openTime === anchor.openTime)
      const reference = anchorPresent ? anchor : existing.previous as MarketCandle
      const reversed = reverseObv(candles, reference, anchorPresent ? 0 : existing.before.values.obv as number)
      before = reversed.before
      candles = reversed.candles
    }
    const origin = Math.min(existing.origin, (candles[0] as MarketCandle).openTime)
    return { ...existing, candles, before, previous: null, previousSample: null, origin,
      projectionPrefix: [], annotationPrefix: noAnnotations,
      originState: origin < existing.origin ? before : existing.originState }
  }
  const retainedStart = (existing.candles[0] as MarketCandle).openTime
  if (first?.openTime === existing.origin && first.openTime < retainedStart) {
    const replay = mergeCandles(existing.candles, incoming)
    const complete = replay.every((candle, index) => candle.openTime > retainedStart || index === 0
      || (replay[index - 1] as MarketCandle).closeTime + 1 === candle.openTime)
    if (complete) return { ...existing, candles: replay, before: existing.originState,
      previous: null, previousSample: null, projectionPrefix: [], annotationPrefix: noAnnotations }
  }
  if (instance.kind === 'obv' && first !== undefined && first.openTime < retainedStart) {
    const previous = existing.previous as MarketCandle
    const replay = mergeCandles([previous], existing.candles, incoming)
    const reversed = reverseObv(replay, previous, existing.before.values.obv as number)
    return { ...existing, candles: reversed.candles, before: reversed.before, previous: null, previousSample: null }
  }
  const candles = mergeCandles(existing.candles, incoming.filter(candle => candle.openTime >= retainedStart))
  return { ...existing, candles }
}

function step(
  instance: IndicatorInstance, candle: MarketCandle, previous: MarketCandle | null,
  state: FormulaState, frame: IndicatorFrame, config: IndicatorRuntimeConfig,
): FormulaSample {
  return stepClassic(instance, candle, previous, state)
    ?? stepSmoothing(instance, candle, previous, state)
    ?? stepMomentum(instance, candle, previous, state)
    ?? stepAdvanced(instance, candle, previous, state)
    ?? stepFeaturedTrend(instance, candle, previous, state)
    ?? stepFeaturedStructure(instance, candle, previous, state, frame.now, config.maxRegions)
    ?? stepTrend(instance, candle, previous, state)
    ?? stepAnchored(instance, candle, previous, state, frame.now, config.maxRegions) as FormulaSample
}

function calculateContext(
  instance: IndicatorInstance, frame: IndicatorFrame, context: Context, config: IndicatorRuntimeConfig, preserveMarkerHistory: boolean,
): { readonly result: IndicatorResult; readonly context: Context } {
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const descriptions = indicatorMetadata[instance.kind].series
  const points = new Map<IndicatorSeriesKey, IndicatorPoint[]>(descriptions.map(spec => [spec.key, []]))
  const directions: IndicatorDirection[] = []
  const trim = Math.max(0, context.candles.length - config.maxCandles)
  let state = context.before
  let before = context.before
  let previous = context.previous
  let previousBefore = context.previous
  let previousSample = context.previousSample
  const raw = [...context.projectionPrefix]
  const markers = [...context.annotationPrefix.markers]
  const segments = [...context.annotationPrefix.segments]
  const latestVisible = frame.market.candles.reduce((latest, candle) => Math.max(latest, candle.openTime), -Infinity)
  let renderState = context.before
  let sampleReady: boolean | undefined
  const incompleteDays = new Set<number>()
  const known = new Set(context.candles.map(candle => candle.openTime))
  if (context.previous !== null) known.add(context.previous.openTime)
  const missingVisible = frame.market.candles.some(candle => !known.has(candle.openTime))
  const collect = (candle: MarketCandle, sample: FormulaSample): void => {
    if (candle.openTime > latestVisible) return
    markers.push(...sample.markers ?? [])
    segments.push(...sample.segments ?? [])
    renderState = sample.state
    if (visible.has(candle.openTime)) sampleReady = sample.ready
  }
  const publish = (candle: MarketCandle, sample: FormulaSample): void => {
    if (instance.kind === 'vwap' && sample.state.values.complete !== 1) incompleteDays.add(Math.floor(candle.openTime / 86_400_000))
    const confirmedAt = candle.closeTime + 1
    for (const value of sample.values) {
      if (!Number.isFinite(value.value)) continue
      const colorIndex = value.colorIndex ?? (instance.kind === 'supertrend' ? sample.direction === 'up' ? 0 : 1 : undefined)
      const target = points.get(value.key) as IndicatorPoint[]
      target.push({ openTime: candle.openTime, value: value.value, confirmedAt, ...(colorIndex === undefined ? {} : { colorIndex }) })
    }
    if (sample.direction !== undefined) directions.push({ openTime: candle.openTime, value: sample.direction, confirmedAt })
  }
  if (context.previous !== null && context.previousSample !== null && visible.has(context.previous.openTime)) {
    collect(context.previous, context.previousSample)
    if (instance.kind === 'ichimoku') raw.push({ candle: context.previous, values: context.previousSample.values })
    else publish(context.previous, context.previousSample)
  }
  for (const [index, candle] of context.candles.entries()) {
    if (gapKinds.has(instance.kind) && previous !== null && previous.closeTime + 1 !== candle.openTime) {
      state = empty
      previous = null
    }
    const sample = step(instance, candle, previous, state, frame, config)
    state = sample.state
    previous = candle
    if (index + 1 === trim) { before = state; previousBefore = candle; previousSample = sample }
    collect(candle, sample)
    if (instance.kind === 'ichimoku') { raw.push({ candle, values: sample.values }); continue }
    if (!visible.has(candle.openTime)) continue
    publish(candle, sample)
  }
  const projection = instance.kind === 'ichimoku' ? projectIchimoku(frame, instance.parameters.displacement, raw, config.maxCandles) : null
  const series: IndicatorSeries[] = descriptions.map(spec => ({ ...spec,
    points: projection === null ? points.get(spec.key) as IndicatorPoint[] : projection.points.get(spec.key) ?? [] }))
  const regions = projection === null ? state.regions ?? [] : projection.regions
  const annotations = projectAnnotations(frame, { markers, segments, zones: renderState.zones ?? [] }, config.maxRegions)
  const publishedMarkers = preserveMarkerHistory ? annotations.orderedMarkers : annotations.markers
  const retained = context.candles.slice(trim)
  const firstRetained = retained[0]?.openTime
  const projectionPrefix = instance.kind === 'ichimoku' && projection !== null && firstRetained !== undefined
    ? projection.ordered.filter(sample => sample.candle.openTime < firstRetained).slice(-instance.parameters.displacement - 1) : []
  const annotationPrefix = firstRetained === undefined ? noAnnotations : {
    markers: annotations.orderedMarkers.filter(marker => marker.confirmedAt <= firstRetained),
    segments: annotations.orderedSegments.filter(segment => segment.confirmedAt <= firstRetained),
  }
  const incompleteAnchor = incompleteDays.size > 0
  const ready = !missingVisible && !incompleteAnchor
    && (sampleReady ?? (series.some(item => item.points.length > 0) || (instance.kind === 'fvg' && (state.counts.processed ?? 0) >= 3)))
  const base = resultBase(instance, frame)
  const anchorTime = instance.kind === 'obv' ? context.anchor?.openTime ?? null
    : instance.kind === 'vwap' ? state.values.day ?? null : null
  return {
    result: { ...base, series, regions, directions, anchorTime,
      ...(publishedMarkers.length === 0 ? {} : { markers: publishedMarkers }),
      ...(annotations.segments.length === 0 ? {} : { segments: annotations.segments }),
      ...(annotations.zones.length === 0 ? {} : { zones: annotations.zones }), status: ready ? 'ready' : 'warming',
      reason: ready ? null : incompleteAnchor || instance.kind === 'vwap' && state.values.complete !== 1
        ? 'anchor-incomplete' : 'not-enough-data' },
    context: { ...context, candles: retained, before, previous: previousBefore, previousSample, projectionPrefix, annotationPrefix,
      mature: context.mature || ready },
  }
}

function calculateStored<Key extends string>(
  frame: IndicatorFrame, instance: IndicatorInstance, config: IndicatorRuntimeConfig,
  contexts: Map<Key, Context>, key: Key, fixedSeed = false,
): IndicatorResult {
  const recursive = indicatorMetadata[instance.kind].recursive
  const cached = contexts.get(key)
  const seeded = cached !== undefined && cached.origin !== null && cached.signature === JSON.stringify(instance.parameters)
  if (recursive && !seeded && frame.historyStatus !== 'ready') {
    return { ...resultBase(instance, frame), status: frame.historyStatus === 'loading' ? 'loading' : 'error',
      reason: frame.historyStatus === 'loading' ? 'source-pending' : 'source-error' }
  }
  const context = prepareContext(instance, frame, cached, fixedSeed)
  const calculated = calculateContext(instance, frame, context, config, fixedSeed && instance.kind === 'dow')
  contexts.set(key, calculated.context)
  return recursive && frame.historyStatus === 'error'
    ? { ...calculated.result, status: 'error', reason: 'source-error' }
    : calculated.result
}

/** 页面持有的纯计算资源。 */
export interface IndicatorEngine {
  /**
   * 按同一代次计算指标，额外历史不扩大可视时间轴。
   * OBV从检查点逆推旧值；其他已裁剪的旧递推段需要原计算起点的完整前缀，缺失时保留可信后缀并标记预热不足。
   * @param frame - 当前行情及真实辅助来源。
   * @param instances - 已校验的指标配置。
   * @returns 按实例顺序排列的计算结果。
   */
  calculate(frame: IndicatorFrame, instances: readonly IndicatorInstance[]): readonly IndicatorResult[]
  /** 释放所有递推和锚点状态；可重复调用。 */
  dispose(): void
}

/**
 * 建立有界的纯计算引擎。
 * @param config - Host已校验的计算资源上限。
 * @returns 同一页面代次内复用的引擎。
 */
export function createIndicatorEngine(config: IndicatorRuntimeConfig): IndicatorEngine {
  const contexts = new Map<IndicatorKind, Context>()
  const sourceContexts = new Map<string, Context>()
  let generation: number | null = null
  let disposed = false
  return {
    calculate(frame, instances) {
      if (disposed) return []
      if (generation !== frame.generation) { contexts.clear(); sourceContexts.clear(); generation = frame.generation }
      const active = new Set(instances.map(instance => instance.kind))
      for (const kind of contexts.keys()) if (!active.has(kind)) contexts.delete(kind)
      const activeSourceKeys = new Set<string>()
      const results = instances.map((instance): IndicatorResult => {
        const free = calculateFreeTrades(instance, frame, config)
          ?? calculateFreeReference(instance, frame, config)
          ?? calculateFreeBook(instance, frame, config)
        if (free !== null) return free
        const basic = calculateFeaturedBasic(frame, instance, config) ?? calculateFeaturedFlow(frame, instance, config)
        if (basic !== null) return basic
        const calculateSource = (
          sourceFrame: IndicatorFrame, normalized: IndicatorInstance, originalKind: IndicatorKind,
        ): IndicatorResult => {
          const sourceGeneration = sourceFrame.sources.find(source => source.interval === sourceFrame.market.interval)?.generation ?? 0
          const key = JSON.stringify([originalKind, sourceFrame.market.interval, normalized.parameters, sourceGeneration])
          activeSourceKeys.add(key)
          return calculateStored(sourceFrame, normalized, config, sourceContexts, key, true)
        }
        const classicSource = calculateFeaturedSource(frame, instance, calculateSource)
          ?? calculateClassicSource(frame, instance, calculateSource)
        if (classicSource !== null) return classicSource
        const source = calculateSourceOverlay(frame, instance)
        if (source !== null) return source
        const base = resultBase(instance, frame)
        if (instance.kind === 'vwap') {
          if (frame.market.product !== 'usdm') return { ...base, status: 'unavailable', reason: 'unsupported-product' }
          if (['3d', '1w', '1M'].includes(frame.market.interval)) return { ...base, status: 'unavailable', reason: 'unsupported-interval' }
        }
        return calculateStored(frame, instance, config, contexts, instance.kind)
      })
      for (const key of sourceContexts.keys()) if (!activeSourceKeys.has(key)) sourceContexts.delete(key)
      return results
    },
    dispose() { disposed = true; contexts.clear(); sourceContexts.clear() },
  }
}
