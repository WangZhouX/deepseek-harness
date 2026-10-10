/** 基于严格右侧确认分形的本地价格结构；不推断订单流或在原分形柱回写交易信号。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { append, copyState, smooth, trueRange } from './formula-math.ts'
import type { MutableFormulaState } from './formula-math.ts'
import { stepConfirmedPivots } from './newfeatured-pivots.ts'
import type { ConfirmedPivot } from './newfeatured-pivots.ts'
import type { FormulaSample, FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorAnnotationKey, IndicatorInstance, IndicatorMarker, IndicatorSegment, IndicatorZone } from './types.ts'

const kinds = ['support-resistance', 'indicator-divergence', 'trendline-breakout', 'dow', 'sweep-reversal'] as const
type StructureInstance = Extract<IndicatorInstance, { readonly kind: typeof kinds[number] }>
const empty: FormulaState = { windows: {}, values: {}, counts: {} }

function handles(instance: IndicatorInstance): instance is StructureInstance {
  return kinds.some(kind => kind === instance.kind)
}

function remember(state: MutableFormulaState, prefix: string, pivot: ConfirmedPivot): void {
  state.values[`${prefix}-price`] = pivot.value
  state.values[`${prefix}-time`] = pivot.openTime
  state.values[`${prefix}-index`] = pivot.index
  state.values[`${prefix}-confirmed`] = pivot.confirmedAt
  state.values[`${prefix}-confirmation-index`] = pivot.confirmationIndex
}

function recalled(state: MutableFormulaState, prefix: string, kind: ConfirmedPivot['kind']): ConfirmedPivot | null {
  const value = state.values[`${prefix}-price`]
  if (value === undefined) return null
  // remember一次写全同一前缀的记录；price是其存在标记。
  return { kind, value, openTime: state.values[`${prefix}-time`] as number, index: state.values[`${prefix}-index`] as number,
    confirmedAt: state.values[`${prefix}-confirmed`] as number, confirmationIndex: state.values[`${prefix}-confirmation-index`] as number }
}

function marker(candle: MarketCandle, labelKey: IndicatorAnnotationKey, direction: IndicatorMarker['direction'], colorIndex: number, value: number, id: string): IndicatorMarker {
  return { id, openTime: candle.openTime, confirmedAt: candle.closeTime + 1, value, labelKey, direction, colorIndex }
}

function zones(
  instance: Extract<StructureInstance, { readonly kind: 'support-resistance' }>, candle: MarketCandle, previous: MarketCandle | null,
  next: MutableFormulaState, pivots: readonly ConfirmedPivot[], markers: IndicatorMarker[], maxRegions: number,
): boolean {
  const { atrPeriod, multiplier } = instance.parameters
  const atr = smooth(next, 'zone-atr', trueRange(candle, previous), atrPeriod, 1 / atrPeriod)
  const at = candle.closeTime + 1
  let current: IndicatorZone[] = (next.zones ?? []).map((zone) => {
    if (zone.status === 'invalidated') return zone
    const invalidated = zone.kind === 'support' ? candle.close < zone.lower : candle.close > zone.upper
    return { ...zone, to: at, updatedAt: at, status: invalidated ? 'invalidated' : 'active' }
  })
  if (atr.ready) for (const pivot of pivots) {
    const kind = pivot.kind === 'low' ? 'support' : 'resistance'
    let nearest: IndicatorZone | null = null
    for (const zone of current) {
      if (zone.kind !== kind || zone.status !== 'active' || pivot.value < zone.lower || pivot.value > zone.upper) continue
      const distance = Math.abs(pivot.value - (zone.lower + zone.upper) / 2)
      if (nearest === null || distance < Math.abs(pivot.value - (nearest.lower + nearest.upper) / 2)) nearest = zone
    }
    let selected: IndicatorZone
    if (nearest === null) {
      const half = atr.value * multiplier
      selected = { id: `zone-${kind}-${pivot.openTime}`, from: candle.openTime, to: at, lower: pivot.value - half, upper: pivot.value + half,
        kind, confirmedAt: at, updatedAt: at, strength: 1, status: 'active', colorIndex: kind === 'support' ? 0 : 1 }
      current.push(selected)
    } else {
      selected = { ...nearest, strength: nearest.strength + 1, updatedAt: at }
      current = current.map(zone => zone.id === selected.id ? selected : zone)
    }
    markers.push(marker(candle, kind, kind === 'support' ? 'up' : 'down', selected.colorIndex, (selected.lower + selected.upper) / 2, `${selected.id}-${at}`))
  }
  next.zones = current.slice(-maxRegions)
  return atr.ready
}

function relativeStrength(gain: number, loss: number): number {
  if (gain === 0 && loss === 0) return 50
  if (loss === 0) return 100
  if (gain === 0) return 0
  return 100 - 100 / (1 + gain / loss)
}

function divergence(
  instance: Extract<StructureInstance, { readonly kind: 'indicator-divergence' }>, candle: MarketCandle, previous: MarketCandle | null,
  next: MutableFormulaState, pivots: readonly ConfirmedPivot[], markers: IndicatorMarker[], segments: IndicatorSegment[],
): boolean {
  if (previous === null) return false
  const { period, left, right, minSeparation, maxSeparation } = instance.parameters
  const change = candle.close - previous.close
  const gain = smooth(next, 'divergence-gain', Math.max(change, 0), period, 1 / period)
  const loss = smooth(next, 'divergence-loss', Math.max(-change, 0), period, 1 / period)
  if (!gain.ready) return false
  const width = left + right + 1
  const indices = append(next, 'divergence-rsi-indices', next.counts['pivot-index'] as number, width)
  const oscillators = append(next, 'divergence-rsi-values', relativeStrength(gain.value, loss.value), width)
  for (const pivot of pivots) {
    const position = indices.indexOf(pivot.index)
    if (position < 0) continue
    const oscillator = oscillators[position] as number
    const prefix = `divergence-${pivot.kind}`
    const old = recalled(next, prefix, pivot.kind)
    if (old !== null) {
      const oldOscillator = next.values[`${prefix}-rsi`] as number
      const separation = pivot.index - old.index
      const bullish = pivot.kind === 'low'
      const qualifies = bullish ? pivot.value < old.value && oscillator > oldOscillator
        : pivot.value > old.value && oscillator < oldOscillator
      if (separation >= minSeparation && separation <= maxSeparation && qualifies) {
        const labelKey = bullish ? 'bullish-divergence' : 'bearish-divergence'
        const direction = bullish ? 'up' : 'down'
        const colorIndex = bullish ? 0 : 1
        const id = `divergence-${pivot.kind}-${old.openTime}-${pivot.openTime}`
        segments.push({ id, from: old.openTime, to: pivot.openTime, fromValue: old.value, toValue: pivot.value,
          confirmedAt: candle.closeTime + 1, labelKey, direction, colorIndex })
        markers.push(marker(candle, labelKey, direction, colorIndex, bullish ? candle.low : candle.high, `${id}-signal`))
      }
    }
    remember(next, prefix, pivot)
    next.values[`${prefix}-rsi`] = oscillator
  }
  return true
}

interface ActiveLine {
  readonly first: ConfirmedPivot
  readonly second: ConfirmedPivot
  readonly formed: number
  readonly armed: boolean
}

function activeLine(next: MutableFormulaState, side: ConfirmedPivot['kind']): ActiveLine | null {
  const prefix = `line-${side}`
  if (next.counts[`${prefix}-active`] !== 1) return null
  // active仅在两个锚点及形成时刻写入完成后设置。
  return { first: recalled(next, `${prefix}-first`, side) as ConfirmedPivot, second: recalled(next, `${prefix}-second`, side) as ConfirmedPivot,
    formed: next.values[`${prefix}-formed`] as number, armed: next.counts[`${prefix}-armed`] === 1 }
}

function lineValue(line: ActiveLine, index: number): number {
  return line.first.value + (line.second.value - line.first.value) * (index - line.first.index) / (line.second.index - line.first.index)
}

function lineSegment(line: ActiveLine, side: ConfirmedPivot['kind'], candle: MarketCandle, index: number): IndicatorSegment {
  const resistance = side === 'high'
  return { id: `line-${side}-${line.first.openTime}-${line.second.openTime}`, from: line.first.openTime, to: candle.openTime,
    fromValue: line.first.value, toValue: lineValue(line, index), confirmedAt: candle.closeTime + 1,
    labelKey: resistance ? 'trend-resistance' : 'trend-support', direction: resistance ? 'down' : 'up', colorIndex: resistance ? 1 : 0 }
}

function trendlines(
  candle: MarketCandle, previous: MarketCandle | null, next: MutableFormulaState,
  pivots: readonly ConfirmedPivot[], markers: IndicatorMarker[], segments: IndicatorSegment[],
): void {
  const index = next.counts['pivot-index'] as number
  const at = candle.closeTime + 1
  for (const side of ['high', 'low'] as const) {
    const line = activeLine(next, side)
    if (line === null) continue
    const current = lineValue(line, index)
    segments.push(lineSegment(line, side, candle, index))
    if (previous !== null && line.armed && at > line.formed) {
      const before = lineValue(line, index - 1)
      const upward = side === 'high'
      const crossed = upward ? previous.close <= before && candle.close > current : previous.close >= before && candle.close < current
      if (crossed) {
        markers.push(marker(candle, upward ? 'breakout-up' : 'breakout-down', upward ? 'up' : 'down', upward ? 2 : 3,
          upward ? candle.low : candle.high, `break-${side}-${line.second.openTime}`))
        next.counts[`line-${side}-active`] = 0
      }
    }
  }
  for (const pivot of pivots) {
    const prefix = `line-${pivot.kind}`
    const old = recalled(next, `trend-${pivot.kind}`, pivot.kind)
    next.counts[`${prefix}-active`] = 0
    if (old !== null && (pivot.kind === 'high' ? pivot.value <= old.value : pivot.value >= old.value)) {
      const line: ActiveLine = { first: old, second: pivot, formed: at, armed: true }
      const current = lineValue(line, index)
      remember(next, `${prefix}-first`, old)
      remember(next, `${prefix}-second`, pivot)
      next.values[`${prefix}-formed`] = at
      next.counts[`${prefix}-active`] = 1
      next.counts[`${prefix}-armed`] = (pivot.kind === 'high' ? candle.close <= current : candle.close >= current) ? 1 : 0
      segments.push(lineSegment(line, pivot.kind, candle, index))
    }
    remember(next, `trend-${pivot.kind}`, pivot)
  }
}

function dow(
  candle: MarketCandle, next: MutableFormulaState, pivots: readonly ConfirmedPivot[], markers: IndicatorMarker[], values: FormulaValue[],
): boolean {
  for (const pivot of pivots) {
    const prefix = `dow-${pivot.kind}`
    const old = recalled(next, `${prefix}-last`, pivot.kind)
    if (old !== null) remember(next, `${prefix}-previous`, old)
    remember(next, `${prefix}-last`, pivot)
  }
  const high = recalled(next, 'dow-high-last', 'high')
  const oldHigh = recalled(next, 'dow-high-previous', 'high')
  const low = recalled(next, 'dow-low-last', 'low')
  const oldLow = recalled(next, 'dow-low-previous', 'low')
  if (high === null || oldHigh === null || low === null || oldLow === null) return false
  const trend = high.value > oldHigh.value && low.value > oldLow.value ? 1 : high.value < oldHigh.value && low.value < oldLow.value ? -1 : 0
  if (next.values['dow-trend'] !== trend) {
    markers.push(marker(candle, trend > 0 ? 'dow-up' : trend < 0 ? 'dow-down' : 'dow-neutral', trend > 0 ? 'up' : trend < 0 ? 'down' : 'neutral',
      trend > 0 ? 2 : trend < 0 ? 3 : 4, candle.close, `dow-${candle.openTime}`))
  }
  next.values['dow-trend'] = trend
  values.push({ key: 'high', value: high.value }, { key: 'low', value: low.value })
  return true
}

function sweeps(candle: MarketCandle, next: MutableFormulaState, pivots: readonly ConfirmedPivot[], markers: IndicatorMarker[]): void {
  for (const side of ['high', 'low'] as const) {
    const prefix = `sweep-${side}`
    const pivot = recalled(next, prefix, side)
    if (pivot === null || next.counts[`${prefix}-consumed`] === 1) continue
    const upward = side === 'low'
    const swept = upward ? candle.low < pivot.value && candle.close >= pivot.value
      : candle.high > pivot.value && candle.close <= pivot.value
    if (swept) {
      markers.push(marker(candle, upward ? 'sweep-up' : 'sweep-down', upward ? 'up' : 'down', upward ? 0 : 1,
        upward ? candle.low : candle.high, `${prefix}-${pivot.openTime}`))
      next.counts[`${prefix}-consumed`] = 1
    }
  }
  for (const pivot of pivots) {
    const prefix = `sweep-${pivot.kind}`
    remember(next, prefix, pivot)
    next.counts[`${prefix}-consumed`] = 0
  }
}

/**
 * 计算固定ATR支阻带、RSI常规背离、有限趋势线突破、局部道氏摆动或价格扫过收回。
 * @param instance - 本组已校验参数；不属于本组返回null。
 * @param candle - 当前真实柱；尚未收盘时不推进确认状态或生成事件。
 * @param previous - 紧邻前柱；缺柱会清空候选与比较锚，禁止跨断档连线。
 * @param state - 前一确认快照；窗口有界且不修改输入。
 * @param now - 当前可知UTC毫秒时刻，右侧确认及触发柱均需已收盘。
 * @param maxRegions - 支阻区域保留上限；新增标记和有限线段由引擎按同一上限保存。
 * @returns 当前形成柱新增标记或同id线段修订、完整区域快照及成熟状态；无信号的成熟窗口仍可用。
 */
export function stepFeaturedStructure(
  instance: IndicatorInstance, candle: MarketCandle, previous: MarketCandle | null,
  state: FormulaState, now: number, maxRegions: number,
): FormulaSample | null {
  if (!handles(instance)) return null
  if (candle.closeTime + 1 > now) return { state, values: [], markers: [], segments: [], ready: state.counts['structure-ready'] === 1 }
  const gap = previous !== null && previous.closeTime + 1 !== candle.openTime
  const base = gap ? empty : state
  const prior = gap ? null : previous
  const { left, right } = instance.parameters
  const discovery = stepConfirmedPivots(candle, prior, base, left, right, now)
  const next = copyState(discovery.state)
  const markers: IndicatorMarker[] = []
  const segments: IndicatorSegment[] = []
  const values: FormulaValue[] = []
  let ready = discovery.ready
  switch (instance.kind) {
    case 'support-resistance': ready = zones(instance, candle, prior, next, discovery.pivots, markers, maxRegions) && ready; break
    case 'indicator-divergence': ready = divergence(instance, candle, prior, next, discovery.pivots, markers, segments) && ready; break
    case 'trendline-breakout': trendlines(candle, prior, next, discovery.pivots, markers, segments); break
    case 'dow': ready = dow(candle, next, discovery.pivots, markers, values); break
    case 'sweep-reversal': sweeps(candle, next, discovery.pivots, markers); break
    /* v8 ignore next 2 -- 封闭联合已穷尽，类型正确的调用无法进入此分支。 */
    default: return assertNever(instance)
  }
  next.counts['structure-ready'] = ready ? 1 : 0
  return { state: next, values, markers, segments, ready }
}
