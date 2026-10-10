/** 公开特色趋势的独立逐根实现；种子和平顶规则属于明示的本地数学变体。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { stepClassic } from './classic.ts'
import { stepMomentum } from './classic-momentum.ts'
import { append, copyState, mean, smooth, trueRange } from './formula-math.ts'
import { stepConfirmedPivots } from './newfeatured-pivots.ts'
import type { MutableFormulaState } from './formula-math.ts'
import type { FormulaSample, FormulaState } from './runtime-types.ts'
import type { IndicatorInstance, IndicatorMarker } from './types.ts'

const kinds = ['ut-bot', 'alphatrend', 'halftrend', 'pivot-supertrend'] as const
type FeaturedInstance = Extract<IndicatorInstance, { readonly kind: typeof kinds[number] }>

/** 只收窄本模块拥有的四项，其余交给分派链。 */
function handles(instance: IndicatorInstance): instance is FeaturedInstance {
  return kinds.some(kind => instance.kind === kind)
}

/** 完整三项历史窗口才能比较前后交叉，长度守卫同时保证各历史值存在。 */
function isTriple(window: readonly number[]): window is readonly [number, number, number] {
  return window.length === 3
}

/** 事件的可知时刻总是形成柱收盘；实际是否闭合由引擎统一过滤。 */
function marker(kind: FeaturedInstance['kind'], candle: MarketCandle, value: number, buy: boolean, colorIndex: number): IndicatorMarker {
  const side = buy ? 'buy' : 'sell'
  return { id: `${kind}:${candle.openTime}:${side}`, openTime: candle.openTime, value,
    confirmedAt: candle.closeTime + 1, labelKey: side, direction: buy ? 'up' : 'down', colorIndex }
}

/** UT真实收盘版：完整Wilder ATR设种，之后按两根收盘相对旧线的四分支追踪。 */
function utBot(
  instance: Extract<FeaturedInstance, { kind: 'ut-bot' }>, candle: MarketCandle,
  previous: MarketCandle | null, state: FormulaState,
): FormulaSample {
  const next = copyState(state)
  const { period, multiplier } = instance.parameters
  const atr = smooth(next, 'atr', trueRange(candle, previous), period, 1 / period)
  if (!atr.ready) return { state: next, values: [], ready: false }
  const distance = atr.value * multiplier
  const oldStop = next.values.stop
  const oldClose = next.values.close ?? candle.close
  let stop: number
  const markers: IndicatorMarker[] = []
  if (oldStop === undefined) stop = candle.close - distance
  else {
    if (candle.close > oldStop && oldClose > oldStop) stop = Math.max(oldStop, candle.close - distance)
    else if (candle.close < oldStop && oldClose < oldStop) stop = Math.min(oldStop, candle.close + distance)
    else stop = candle.close > oldStop ? candle.close - distance : candle.close + distance
    if (oldClose <= oldStop && candle.close > stop) markers.push(marker(instance.kind, candle, candle.low, true, 1))
    else if (oldClose >= oldStop && candle.close < stop) markers.push(marker(instance.kind, candle, candle.high, false, 2))
  }
  const direction = candle.close > stop ? 1 : candle.close < stop ? -1 : next.values.direction ?? 1
  next.values.stop = stop
  next.values.close = candle.close
  next.values.direction = direction
  return { state: next, values: [{ key: 'ut-stop', value: stop }], markers,
    direction: direction === 1 ? 'up' : 'down', ready: true }
}

/** Alpha动量复用已定义MFI或RSI，真实零量保持当前用户选择。 */
function alphaMomentum(
  instance: Extract<FeaturedInstance, { kind: 'alphatrend' }>, candle: MarketCandle,
  previous: MarketCandle | null, state: FormulaState,
): FormulaSample {
  const parameters = { period: instance.parameters.period }
  // 这两种声明种类由对应模块完全拥有，不会返回null。
  const result = instance.parameters.momentum === 'mfi'
    ? stepMomentum({ ...instance, kind: 'mfi', parameters }, candle, previous, state)
    : stepClassic({ ...instance, kind: 'rsi', parameters }, candle, previous, state)
  return result as FormulaSample
}

/** Alpha本地SMA真实波幅变体；两柱延迟是真实历史值，不向未来平移。 */
function alphaTrend(
  instance: Extract<FeaturedInstance, { kind: 'alphatrend' }>, candle: MarketCandle,
  previous: MarketCandle | null, state: FormulaState,
): FormulaSample {
  const momentum = alphaMomentum(instance, candle, previous, state)
  const next = copyState(momentum.state)
  const { period, multiplier } = instance.parameters
  const ranges = append(next, 'alpha-ranges', trueRange(candle, previous), period)
  const oscillator = momentum.values.find(value => value.key === 'mfi' || value.key === 'rsi')?.value
  if (ranges.length !== period || oscillator === undefined) return { state: next, values: [], ready: false }
  const bullish = oscillator >= 50
  const distance = mean(ranges) * multiplier
  const candidate = bullish ? candle.low - distance : candle.high + distance
  const oldAlpha = next.values.alpha
  const alpha = oldAlpha === undefined ? candidate : bullish ? Math.max(oldAlpha, candidate) : Math.min(oldAlpha, candidate)
  const history = next.windows['alpha-history'] ?? []
  const values: FormulaSample['values'][number][] = [{ key: 'alpha', value: alpha }]
  const delayed = history.length >= 2 ? history[history.length - 2] : undefined
  if (delayed !== undefined) values.push({ key: 'alpha-delayed', value: delayed })
  const markers: IndicatorMarker[] = []
  if (isTriple(history)) {
    const previousAlpha = history[2]
    const previousDelayed = history[0]
    const currentDelayed = history[1]
    if (alpha > currentDelayed && previousAlpha <= previousDelayed && next.values.lastSignal !== 1) {
      markers.push(marker(instance.kind, candle, alpha, true, 2))
      next.values.lastSignal = 1
    } else if (alpha < currentDelayed && previousAlpha >= previousDelayed && next.values.lastSignal !== -1) {
      markers.push(marker(instance.kind, candle, alpha, false, 3))
      next.values.lastSignal = -1
    }
  }
  const direction = delayed === undefined || alpha === delayed ? next.values.direction ?? (bullish ? 1 : -1) : alpha > delayed ? 1 : -1
  next.values.alpha = alpha
  next.values.direction = direction
  append(next, 'alpha-history', alpha, 3)
  return { state: next, values, markers, direction: direction === 1 ? 'up' : 'down', ready: true }
}

/** HalfTrend已初始化的价格状态，不以零价格代替首柱。 */
interface HalfState {
  trend: number
  pending: number
  maxLow: number
  minHigh: number
  up: number
  down: number
  outputReady: number
}

/** HalfTrend在振幅完整后持续推进状态，ATR尚未预热也不暂停状态机。 */
function halfState(
  next: MutableFormulaState, half: HalfState, candle: MarketCandle, previous: MarketCandle | null, amplitude: number,
): boolean {
  const highs = append(next, 'high', candle.high, amplitude)
  const lows = append(next, 'low', candle.low, amplitude)
  if (highs.length !== amplitude) return false
  const high = Math.max(...highs)
  const low = Math.min(...lows)
  const oldTrend = half.trend
  if (half.pending === 1) {
    half.maxLow = Math.max(low, half.maxLow)
    if (previous !== null && mean(highs) < half.maxLow && candle.close < previous.low) {
      half.trend = 1
      half.pending = 0
      half.minHigh = high
    }
  } else {
    half.minHigh = Math.min(high, half.minHigh)
    if (previous !== null && mean(lows) > half.minHigh && candle.close > previous.high) {
      half.trend = 0
      half.pending = 1
      half.maxLow = low
    }
  }
  if (half.trend === 0) half.up = oldTrend === 1 ? half.down : Math.max(half.maxLow, half.up)
  else half.down = oldTrend === 0 ? half.up : Math.min(half.minHigh, half.down)
  return true
}

/** HalfTrend主线接续前方向的追踪线；通道宽为deviation×ATR/2。 */
function halfTrend(
  instance: Extract<FeaturedInstance, { kind: 'halftrend' }>, candle: MarketCandle,
  previous: MarketCandle | null, state: FormulaState,
): FormulaSample {
  const next = copyState(state)
  const { amplitude, atrPeriod, channelDeviation } = instance.parameters
  const half: HalfState = { trend: next.values.trend ?? 0, pending: next.values.pending ?? 0,
    maxLow: next.values.maxLow ?? candle.low, minHigh: next.values.minHigh ?? candle.high,
    up: next.values.up ?? candle.low, down: next.values.down ?? candle.high, outputReady: next.values.outputReady ?? 0 }
  const oldTrend = half.trend
  const wasReady = half.outputReady === 1
  const atr = smooth(next, 'atr', trueRange(candle, previous), atrPeriod, 1 / atrPeriod)
  const amplitudeReady = halfState(next, half, candle, previous, amplitude)
  Object.assign(next.values, half)
  if (!amplitudeReady || !atr.ready) return { state: next, values: [], ready: false }
  const trend = half.trend
  const line = trend === 0 ? half.up : half.down
  const width = channelDeviation * atr.value / 2
  const upper = line + width
  const lower = line - width
  const markers: IndicatorMarker[] = []
  if (wasReady && trend !== oldTrend) {
    markers.push(marker(instance.kind, candle, trend === 0 ? lower : upper, trend === 0, trend === 0 ? 3 : 4))
  }
  next.values.outputReady = 1
  return { state: next, values: [{ key: 'halftrend', value: line }, { key: 'upper', value: upper }, { key: 'lower', value: lower }],
    markers, direction: trend === 0 ? 'up' : 'down', ready: true }
}

/** 确认枢轴中心采用2:1历史权重，ATR上下追踪带采用明确本地种子。 */
function pivotSupertrend(
  instance: Extract<FeaturedInstance, { kind: 'pivot-supertrend' }>, candle: MarketCandle,
  previous: MarketCandle | null, state: FormulaState,
): FormulaSample {
  const { pivotPeriod, atrPeriod, multiplier } = instance.parameters
  const pivotResult = stepConfirmedPivots(candle, previous, state, pivotPeriod, pivotPeriod, candle.closeTime + 1)
  const next = copyState(pivotResult.state)
  const atr = smooth(next, 'atr', trueRange(candle, previous), atrPeriod, 1 / atrPeriod)
  const pivot = pivotResult.pivots.find(item => item.kind === 'high') ?? pivotResult.pivots.find(item => item.kind === 'low')
  if (pivot !== undefined) next.values.center = next.values.center === undefined ? pivot.value : (2 * next.values.center + pivot.value) / 3
  const center = next.values.center
  if (center === undefined || !atr.ready) return { state: next, values: [], ready: false }
  const baseUp = center - multiplier * atr.value
  const baseDown = center + multiplier * atr.value
  const oldUp = next.values.up
  const oldDown = next.values.down
  const oldClose = next.values.close ?? candle.close
  const up = oldUp !== undefined && oldClose > oldUp ? Math.max(oldUp, baseUp) : baseUp
  const down = oldDown !== undefined && oldClose < oldDown ? Math.min(oldDown, baseDown) : baseDown
  const oldDirection = next.values.direction
  const direction = oldDown !== undefined && candle.close > oldDown ? 1
    : oldUp !== undefined && candle.close < oldUp ? -1 : oldDirection ?? 1
  const line = direction === 1 ? up : down
  const markers: IndicatorMarker[] = []
  if (oldDirection !== undefined && direction !== oldDirection) {
    markers.push(marker(instance.kind, candle, line, direction === 1, direction === 1 ? 2 : 3))
  }
  next.values.up = up
  next.values.down = down
  next.values.close = candle.close
  next.values.direction = direction
  return { state: next, values: [{ key: 'pivot-supertrend', value: line }, { key: 'center', value: center }], markers,
    direction: direction === 1 ? 'up' : 'down', ready: true }
}

/**
 * 计算一根公开趋势公式。
 * @param instance - 已校验的指标与参数。
 * @param candle - 当前真实K线。
 * @param previous - 相邻前柱，首次或断档重置后为null。
 * @param state - 前一根不可变状态。
 * @returns 当前公式结果；非本模块种类返回null。
 */
export function stepFeaturedTrend(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  if (!handles(instance)) return null
  switch (instance.kind) {
    case 'ut-bot': return utBot(instance, candle, previous, state)
    case 'alphatrend': return alphaTrend(instance, candle, previous, state)
    case 'halftrend': return halfTrend(instance, candle, previous, state)
    case 'pivot-supertrend': return pivotSupertrend(instance, candle, previous, state)
    /* v8 ignore next 2 -- 四项封闭联合已穷尽，其他指标在入口交由分派链处理。 */
    default: return assertNever(instance)
  }
}
