/** 高级经典指标的因果公式；只消费当根和已有状态，不回写历史。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { append, copyState, mean, smooth, trueRange } from './formula-math.ts'
import type { MutableFormulaState } from './formula-math.ts'
import type { FormulaSample, FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorInstance, IndicatorParametersMap } from './types.ts'

/** 完整窗口的总体标准差，分母为窗口长度。 */
function deviation(window: readonly number[]): number {
  const average = mean(window)
  return Math.sqrt(window.reduce((sum, value) => sum + (value - average) ** 2, 0) / window.length)
}

/** 当前窗口最小二乘直线在最后一个样本上的值；单样本直接返回原值。 */
function regressionEnd(window: readonly number[]): number {
  const average = mean(window)
  const center = (window.length - 1) / 2
  const denominator = window.reduce((sum, _value, index) => sum + (index - center) ** 2, 0)
  const slope = denominator === 0 ? 0
    : window.reduce((sum, value, index) => sum + (index - center) * (value - average), 0) / denominator
  return average + slope * center
}

/** Ehlers型Fisher递推；平盘归一化为零，安全裁剪避免对数发散。 */
function fisher(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, parameters: IndicatorParametersMap['fisher']): void {
  const price = (candle.high + candle.low) / 2
  const window = append(state, 'price', price, parameters.period)
  if (window.length !== parameters.period) return
  const high = Math.max(...window)
  const low = Math.min(...window)
  const normalized = high === low ? 0 : (price - low) / (high - low) - 0.5
  const weighted = 0.66 * normalized + 0.67 * (state.values.normalized ?? 0)
  const bounded = weighted > 0.99 ? 0.999 : weighted < -0.99 ? -0.999 : weighted
  const previous = state.values.fisher ?? 0
  const current = 0.5 * Math.log((1 + bounded) / (1 - bounded)) + 0.5 * previous
  state.values.normalized = bounded
  state.values.fisher = current
  values.push({ key: 'fisher', value: current }, { key: 'trigger', value: previous })
}

/** LazyBear修正版挤压动量；回归输入为已完成KC窗口的逐根价格残差。 */
function squeeze(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, previous: MarketCandle | null, parameters: IndicatorParametersMap['squeeze']): void {
  const { period, multiplier, kcPeriod, kcMultiplier } = parameters
  const closes = append(state, 'close', candle.close, Math.max(period, kcPeriod))
  const highs = append(state, 'high', candle.high, kcPeriod)
  const lows = append(state, 'low', candle.low, kcPeriod)
  const ranges = append(state, 'range', trueRange(candle, previous), kcPeriod)
  if (highs.length !== kcPeriod) return
  const middle = mean(closes.slice(-kcPeriod))
  const delta = candle.close - ((Math.max(...highs) + Math.min(...lows)) / 2 + middle) / 2
  const residuals = append(state, 'residual', delta, kcPeriod)
  if (residuals.length === kcPeriod) {
    const momentum = regressionEnd(residuals)
    const previousMomentum = state.values.momentum ?? 0
    const colorIndex = momentum > 0 ? momentum > previousMomentum ? 0 : 1 : momentum < previousMomentum ? 2 : 3
    state.values.momentum = momentum
    values.push({ key: 'momentum', value: momentum, colorIndex })
  }
  if (closes.length < period) return
  const prices = closes.slice(-period)
  const basis = mean(prices)
  const spread = multiplier * deviation(prices)
  const width = kcMultiplier * mean(ranges)
  const on = basis - spread > middle - width && basis + spread < middle + width
  const off = basis - spread < middle - width && basis + spread > middle + width
  values.push({ key: 'squeeze-state', value: 0, colorIndex: on ? 4 : off ? 5 : 6 })
}

/** WaveTrend原始双线与差值，前级完整设种后再喂入后级。 */
function wavetrend(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, parameters: IndicatorParametersMap['wavetrend']): void {
  const { channel, average, signal } = parameters
  const price = (candle.high + candle.low + candle.close) / 3
  const esa = smooth(state, 'esa', price, channel, 2 / (channel + 1))
  if (!esa.ready) return
  const distance = smooth(state, 'distance', Math.abs(price - esa.value), channel, 2 / (channel + 1))
  if (!distance.ready) return
  const ci = distance.value === 0 ? 0 : (price - esa.value) / (0.015 * distance.value)
  const first = smooth(state, 'wt1', ci, average, 2 / (average + 1))
  if (!first.ready) return
  values.push({ key: 'wt1', value: first.value })
  const window = append(state, 'signal', first.value, signal)
  if (window.length === signal) {
    const second = mean(window)
    values.push({ key: 'wt2', value: second }, { key: 'histogram', value: first.value - second })
  }
}

/** 官方SMI Ergodic比例版本，不把结果放大100倍。 */
function ergodic(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, previous: MarketCandle | null, parameters: IndicatorParametersMap['smi-ergodic']): void {
  if (previous === null) return
  const { fast, slow, signal } = parameters
  const change = candle.close - previous.close
  const numerator = smooth(state, 'fastChange', change, fast, 2 / (fast + 1))
  const denominator = smooth(state, 'fastAbsolute', Math.abs(change), fast, 2 / (fast + 1))
  if (!numerator.ready) return
  const doubleChange = smooth(state, 'slowChange', numerator.value, slow, 2 / (slow + 1))
  const doubleAbsolute = smooth(state, 'slowAbsolute', denominator.value, slow, 2 / (slow + 1))
  if (!doubleChange.ready) return
  const smi = doubleAbsolute.value === 0 ? 0 : doubleChange.value / doubleAbsolute.value
  values.push({ key: 'smi', value: smi })
  const smoothed = smooth(state, 'signal', smi, signal, 2 / (signal + 1))
  if (smoothed.ready) values.push({ key: 'signal', value: smoothed.value }, { key: 'histogram', value: smi - smoothed.value })
}

/** Wilder RSI的平盘、单边涨跌边界。 */
function relativeStrength(gain: number, loss: number): number {
  if (gain === 0 && loss === 0) return 50
  if (loss === 0) return 100
  return 100 - 100 / (1 + gain / loss)
}

/** QQE跟踪带，以当前RSI相对前一根固定带的单向穿越改变方向。 */
function qqeBands(state: MutableFormulaState, values: FormulaValue[], current: number, previous: number, distance: number): 'up' | 'down' {
  const oldLong = state.values.long
  const oldShort = state.values.short
  const newLong = current - distance
  const newShort = current + distance
  const long = oldLong !== undefined && previous > oldLong && current > oldLong ? Math.max(oldLong, newLong) : newLong
  const short = oldShort !== undefined && previous < oldShort && current < oldShort ? Math.min(oldShort, newShort) : newShort
  let direction = state.values.direction ?? 1
  if (oldShort !== undefined && previous <= oldShort && current > oldShort) direction = 1
  else if (oldLong !== undefined && previous >= oldLong && current < oldLong) direction = -1
  state.values.long = long
  state.values.short = short
  state.values.direction = direction
  values.push({ key: 'qqe', value: direction === 1 ? long : short })
  return direction === 1 ? 'up' : 'down'
}

/** Glaz QQE MT4结构，EMA种子与方向交叉规则采用本地明确定义。 */
function qqe(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, previous: MarketCandle | null, parameters: IndicatorParametersMap['qqe']): 'up' | 'down' | undefined {
  if (previous === null) return
  const { period, smoothing, multiplier } = parameters
  const change = candle.close - previous.close
  const gain = smooth(state, 'gain', Math.max(change, 0), period, 1 / period)
  const loss = smooth(state, 'loss', Math.max(-change, 0), period, 1 / period)
  if (!gain.ready) return
  const rsi = smooth(state, 'rsi', relativeStrength(gain.value, loss.value), smoothing, 2 / (smoothing + 1))
  if (!rsi.ready) return
  values.push({ key: 'rsi', value: rsi.value })
  const oldRsi = state.values.previousRsi
  state.values.previousRsi = rsi.value
  if (oldRsi === undefined) return
  const wildersPeriod = 2 * period - 1
  const first = smooth(state, 'atrRsi', Math.abs(rsi.value - oldRsi), wildersPeriod, 2 / (wildersPeriod + 1))
  if (!first.ready) return
  const second = smooth(state, 'dar', first.value, wildersPeriod, 2 / (wildersPeriod + 1))
  if (!second.ready) return
  return qqeBands(state, values, rsi.value, oldRsi, second.value * multiplier)
}

/** LazyBear未平滑主线VFI，使用前N柱量均值与固定30柱收益波动。 */
function vfi(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, previous: MarketCandle | null, parameters: IndicatorParametersMap['vfi']): void {
  const { period, coefficient, volumeMultiplier, signal } = parameters
  const previousVolumes = state.windows.volume ?? []
  append(state, 'volume', candle.volume.value, period)
  if (previous === null) return
  const typical = (candle.high + candle.low + candle.close) / 3
  const previousTypical = (previous.high + previous.low + previous.close) / 3
  if (typical <= 0 || previousTypical <= 0) {
    // 零价输入可通过行情解析；对数未定义时留白并重建整条收益、flow和信号链。
    delete state.windows.returns
    delete state.windows.flows
    delete state.windows.signal
    delete state.values.signal
    return
  }
  const returns = append(state, 'returns', Math.log(typical) - Math.log(previousTypical), 30)
  if (returns.length !== 30 || previousVolumes.length !== period) return
  const averageVolume = mean(previousVolumes)
  const cutoff = coefficient * deviation(returns) * candle.close
  const cappedVolume = Math.min(candle.volume.value, averageVolume * volumeMultiplier)
  const change = typical - previousTypical
  const flow = change > cutoff ? cappedVolume : change < -cutoff ? -cappedVolume : 0
  const flows = append(state, 'flows', flow, period)
  if (flows.length !== period) return
  const current = averageVolume === 0 ? 0 : flows.reduce((sum, item) => sum + item, 0) / averageVolume
  values.push({ key: 'vfi', value: current })
  const smoothed = smooth(state, 'signal', current, signal, 2 / (signal + 1))
  if (smoothed.ready) values.push({ key: 'signal', value: smoothed.value }, { key: 'histogram', value: current - smoothed.value })
}

/** Williams Vix Fix与ChrisMoody阈值；最高值比例不是统计百分位。 */
function vixFix(state: MutableFormulaState, values: FormulaValue[], candle: MarketCandle, parameters: IndicatorParametersMap['vix-fix']): void {
  const { period, bandPeriod, multiplier, rangePeriod, percentile } = parameters
  const closes = append(state, 'close', candle.close, period)
  if (closes.length !== period) return
  const highest = Math.max(...closes)
  const current = highest === 0 ? 0 : 100 * (highest - candle.low) / highest
  const bands = append(state, 'bands', current, bandPeriod)
  const ranges = append(state, 'ranges', current, rangePeriod)
  const upper = bands.length === bandPeriod ? mean(bands) + multiplier * deviation(bands) : undefined
  const high = ranges.length === rangePeriod ? Math.max(...ranges) * percentile : undefined
  const highlighted = (upper !== undefined && current >= upper) || (high !== undefined && current >= high)
  values.push({ key: 'vix', value: current, colorIndex: highlighted ? 1 : 0 })
  if (upper !== undefined) values.push({ key: 'upper', value: upper })
  if (high !== undefined) values.push({ key: 'high', value: high })
}

/**
 * 逐根计算高级经典指标。
 * @param instance - 已校验的指标参数与显示偏好。
 * @param candle - 当前真实K线。
 * @param previous - 相邻前柱，首根为null。
 * @param state - 前一步只读状态。
 * @returns 当前公式结果；其他模块负责的种类返回null。
 */
export function stepAdvanced(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  const next = copyState(state)
  const values: FormulaValue[] = []
  let direction: 'up' | 'down' | undefined
  switch (instance.kind) {
    case 'fisher': fisher(next, values, candle, instance.parameters); break
    case 'squeeze': squeeze(next, values, candle, previous, instance.parameters); break
    case 'wavetrend': wavetrend(next, values, candle, instance.parameters); break
    case 'smi-ergodic': ergodic(next, values, candle, previous, instance.parameters); break
    case 'qqe': direction = qqe(next, values, candle, previous, instance.parameters); break
    case 'vfi': vfi(next, values, candle, previous, instance.parameters); break
    case 'vix-fix': vixFix(next, values, candle, instance.parameters); break
    // 此模块只拥有七项；其他已声明种类继续交给公式分派链。
    default: return null
  }
  return { state: next, values, ...(direction === undefined ? {} : { direction }) }
}
