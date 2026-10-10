/** 价格结构共用的严格分形；原柱位置与右侧确认时刻分别保存。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { append, copyState } from './formula-math.ts'
import type { FormulaState } from './runtime-types.ts'

/** 一个已取得完整右侧闭合邻柱的价格极值。 */
export interface ConfirmedPivot {
  readonly kind: 'high' | 'low'
  readonly openTime: number
  readonly value: number
  readonly index: number
  readonly confirmationIndex: number
  readonly confirmedAt: number
}

/** 一步仅返回当前确认柱新增的极值，ready表示已有完整连续窗口。 */
export interface ConfirmedPivotStep {
  readonly state: FormulaState
  readonly pivots: readonly ConfirmedPivot[]
  readonly ready: boolean
}

/**
 * 接入一根闭合真实柱；左右邻柱均需严格低于高点或高于低点，相等不认定分形。
 * @param candle - 当前真实柱，尚未闭合时不推进状态。
 * @param previous - 紧邻前柱；首柱或断档后重新积累候选窗口。
 * @param state - 调用方的前柱快照，仅更新pivot命名字段并保留其它字段。
 * @param left - 已校验的左侧邻柱数。
 * @param right - 已校验的右侧确认邻柱数。
 * @param now - 当前已知的UTC毫秒时刻。
 * @returns 新快照、当前确认的零至两个分形及窗口成熟状态；index从当前连续段零开始。
 */
export function stepConfirmedPivots(
  candle: MarketCandle, previous: MarketCandle | null, state: FormulaState,
  left: number, right: number, now: number,
): ConfirmedPivotStep {
  const width = left + right + 1
  if (candle.closeTime + 1 > now) return { state, pivots: [], ready: state.windows['pivot-highs']?.length === width }
  const next = copyState(state)
  const contiguous = previous !== null && previous.closeTime + 1 === candle.openTime
  if (!contiguous) {
    next.windows['pivot-highs'] = []
    next.windows['pivot-lows'] = []
    next.windows['pivot-times'] = []
  }
  const confirmationIndex = contiguous ? (state.counts['pivot-index'] ?? -1) + 1 : 0
  next.counts['pivot-index'] = confirmationIndex
  const highs = append(next, 'pivot-highs', candle.high, width)
  const lows = append(next, 'pivot-lows', candle.low, width)
  const times = append(next, 'pivot-times', candle.openTime, width)
  const ready = highs.length === width
  const pivots: ConfirmedPivot[] = []
  if (ready) {
    // 完整窗口的中心索引由已校验的left和right保证存在。
    const high = highs[left] as number
    const low = lows[left] as number
    const openTime = times[left] as number
    const base = { openTime, index: confirmationIndex - right, confirmationIndex, confirmedAt: candle.closeTime + 1 }
    if (highs.every((value, index) => index === left || high > value)) pivots.push({ ...base, kind: 'high', value: high })
    if (lows.every((value, index) => index === left || low < value)) pivots.push({ ...base, kind: 'low', value: low })
  }
  return { state: next, pivots, ready }
}

/**
 * 依次回放真实柱并收集已确认分形，断档后的索引重新从零计数。
 * @param candles - 按真实开盘时间升序排列的柱。
 * @param left - 已校验的左侧邻柱数。
 * @param right - 已校验的右侧确认邻柱数。
 * @param now - 只允许使用不晚于此时刻的已闭合柱。
 * @returns 依确认先后排列的分形；同柱双极值先高后低。
 */
export function discoverPivots(candles: readonly MarketCandle[], left: number, right: number, now: number): readonly ConfirmedPivot[] {
  let state: FormulaState = { windows: {}, values: {}, counts: {} }
  let previous: MarketCandle | null = null
  const pivots: ConfirmedPivot[] = []
  for (const candle of candles) {
    const step = stepConfirmedPivots(candle, previous, state, left, right, now)
    state = step.state
    pivots.push(...step.pivots)
    previous = candle
  }
  return pivots
}
