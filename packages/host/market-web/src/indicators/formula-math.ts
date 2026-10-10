/** 逐根公式共用的有界窗口、均值种子和平滑运算。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorRegion, IndicatorSeriesKey, IndicatorZone } from './types.ts'

/** 一步计算独占的可写记录；窗口与区域元素仍是只读值。 */
export interface MutableFormulaState {
  windows: Partial<Record<string, readonly number[]>>
  values: Partial<Record<string, number>>
  counts: Partial<Record<string, number>>
  regions?: readonly IndicatorRegion[]
  zones?: readonly IndicatorZone[]
}

/** 平滑值及种子是否已经取得完整周期。 */
export interface SmoothedValue {
  readonly ready: boolean
  readonly value: number
}

/**
 * 建立当前步独占的可写记录，后续赋值不修改旧状态。
 * @param state - 前一步只读状态。
 * @returns 独立记录，复用其中的只读窗口、区域和价格带。
 */
export function copyState(state: FormulaState): MutableFormulaState {
  return { windows: { ...state.windows }, values: { ...state.values }, counts: { ...state.counts },
    ...(state.regions === undefined ? {} : { regions: state.regions }),
    ...(state.zones === undefined ? {} : { zones: state.zones }) }
}

/**
 * 向命名窗口追加一个数值，只保留最近period项。
 * @param state - 当前步独占状态。
 * @param key - 本指标内唯一的窗口名。
 * @param value - 当前有效输入。
 * @param period - 已校验的正整数窗口长度。
 * @returns 更新后的只读窗口。
 */
export function append(state: MutableFormulaState, key: string, value: number, period: number): readonly number[] {
  const window = [...state.windows[key] ?? [], value].slice(-period)
  state.windows[key] = window
  return window
}

/**
 * 求非空数列的算术均值。
 * @param window - 至少有一项的有效数列。
 * @returns 算术均值。
 */
export function mean(window: readonly number[]): number {
  return window.reduce((sum, value) => sum + value, 0) / window.length
}

/**
 * 首period个有效输入取均值为种子，之后按指定权重递推；零种子保持有效。
 * @param state - 当前步独占状态。
 * @param key - 本指标内唯一的平滑阶段名。
 * @param value - 当前有效输入；前级尚未预热时调用方不得喂入占位值。
 * @param period - 已校验的正整数种子周期。
 * @param weight - EMA或Wilder等已明确规则的平滑权重。
 * @returns 当前均值及种子完成状态；未完成时不得发布数值。
 */
export function smooth(state: MutableFormulaState, key: string, value: number, period: number, weight: number): SmoothedValue {
  const previous = state.values[key]
  if (previous !== undefined) {
    const current = previous + weight * (value - previous)
    state.values[key] = current
    return { ready: true, value: current }
  }
  const window = append(state, key, value, period)
  const current = mean(window)
  const ready = window.length === period
  if (ready) state.values[key] = current
  return { ready, value: current }
}

/**
 * 将已经完成种子的数值加入当前柱输出。
 * @param values - 当前柱的输出集合。
 * @param key - 固定的曲线键。
 * @param average - 当前平滑阶段结果。
 */
export function publish(values: FormulaValue[], key: IndicatorSeriesKey, average: SmoothedValue): void {
  if (average.ready) values.push({ key, value: average.value })
}

/**
 * 计算包含前收跳空的真实波幅。
 * @param candle - 当前真实柱。
 * @param previous - 前一真实柱；首根为null。
 * @returns 首根高低差，或高低差与前收差的最大值。
 */
export function trueRange(candle: MarketCandle, previous: MarketCandle | null): number {
  return previous === null ? candle.high - candle.low
    : Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close))
}
