/** 使用真实OHLCV逐根计算动量、资金流和SAR；所有窗口均有明确上限。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { append, copyState, mean, publish, smooth, trueRange } from './formula-math.ts'
import type { MutableFormulaState } from './formula-math.ts'
import type { FormulaSample, FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorInstance } from './types.ts'

const kinds = ['cci', 'mfi', 'wr', 'dmi', 'stoch-rsi', 'skdj', 'adx', 'ao', 'roc', 'volume-ratio', 'cmf', 'sar'] as const
type MomentumInstance = Extract<IndicatorInstance, { readonly kind: typeof kinds[number] }>

function handles(instance: IndicatorInstance): instance is MomentumInstance {
  return kinds.some(kind => kind === instance.kind)
}

function relativeStrength(gain: number, loss: number): number {
  if (gain === 0 && loss === 0) return 50
  if (loss === 0) return 100
  if (gain === 0) return 0
  return 100 - 100 / (1 + gain / loss)
}

function typicalPrice(candle: MarketCandle): number {
  return (candle.high + candle.low + candle.close) / 3
}

/** SAR种子同时写入四个递推值；检查其唯一种子标记即可收窄内部记录。 */
function hasSARSeed(state: MutableFormulaState): state is MutableFormulaState & {
  values: Record<'sar' | 'ep' | 'af' | 'direction', number>
} {
  return state.values.sar !== undefined
}

/** 高低窗口完整后才发布区间，平盘由各指标选择确定的中点值。 */
function range(state: MutableFormulaState, candle: MarketCandle, period: number): { high: number; low: number } | null {
  const highs = append(state, 'high', candle.high, period)
  const lows = append(state, 'low', candle.low, period)
  return highs.length === period ? { high: Math.max(...highs), low: Math.min(...lows) } : null
}

/** 第一个方向变化需要前柱；Wilder均值取完整period个变化为种子。 */
function directional(
  next: MutableFormulaState,
  candle: MarketCandle,
  previous: MarketCandle | null,
  period: number,
  signal: number,
  includeDirections: boolean,
  values: FormulaValue[],
): void {
  if (previous === null) return
  const upward = candle.high - previous.high
  const downward = previous.low - candle.low
  const plus = upward > downward && upward > 0 ? upward : 0
  const minus = downward > upward && downward > 0 ? downward : 0
  const tr = smooth(next, 'tr', trueRange(candle, previous), period, 1 / period)
  const positive = smooth(next, 'plus', plus, period, 1 / period)
  const negative = smooth(next, 'minus', minus, period, 1 / period)
  if (!tr.ready) return
  const plusDI = tr.value === 0 ? 0 : 100 * positive.value / tr.value
  const minusDI = tr.value === 0 ? 0 : 100 * negative.value / tr.value
  if (includeDirections) values.push({ key: 'plusDI', value: plusDI }, { key: 'minusDI', value: minusDI })
  const total = plusDI + minusDI
  const dx = total === 0 ? 0 : 100 * Math.abs(plusDI - minusDI) / total
  publish(values, 'adx', smooth(next, 'adx', dx, signal, 1 / signal))
}

/**
 * SAR本地初始化规则：首两收盘不跌则向上，否则向下；SAR取两柱低点最小值或高点最大值，EP取相反极值，AF从start开始。
 * 后续投影夹在前两根低点之下或高点之上，仅严格穿越才转向；转向时重置AF并使用当前柱极值建立新EP。
 */
function parabolic(
  next: MutableFormulaState,
  candle: MarketCandle,
  previous: MarketCandle | null,
  parameters: Extract<IndicatorInstance, { readonly kind: 'sar' }>['parameters'],
  values: FormulaValue[],
): void {
  const oldHighs = next.windows['sar-high'] ?? []
  const oldLows = next.windows['sar-low'] ?? []
  append(next, 'sar-high', candle.high, 2)
  append(next, 'sar-low', candle.low, 2)
  if (previous === null) return
  let currentSAR: number
  if (!hasSARSeed(next)) {
    const upward = candle.close >= previous.close
    next.values.direction = upward ? 1 : -1
    currentSAR = upward ? Math.min(previous.low, candle.low) : Math.max(previous.high, candle.high)
    next.values.ep = upward ? Math.max(previous.high, candle.high) : Math.min(previous.low, candle.low)
    next.values.af = parameters.start
  } else {
    const upward = next.values.direction === 1
    const ep = next.values.ep
    const acceleration = next.values.af
    const projected = next.values.sar + acceleration * (ep - next.values.sar)
    const bounded = upward ? Math.min(projected, ...oldLows) : Math.max(projected, ...oldHighs)
    const reversal = upward ? candle.low < bounded : candle.high > bounded
    if (reversal) {
      next.values.direction = upward ? -1 : 1
      currentSAR = upward ? Math.max(ep, previous.high, candle.high) : Math.min(ep, previous.low, candle.low)
      next.values.ep = upward ? candle.low : candle.high
      next.values.af = parameters.start
    } else {
      currentSAR = bounded
      const extended = upward ? candle.high > ep : candle.low < ep
      if (extended) {
        next.values.ep = upward ? candle.high : candle.low
        next.values.af = Math.min(parameters.maximum, acceleration + parameters.step)
      }
    }
  }
  next.values.sar = currentSAR
  values.push({ key: 'sar', value: currentSAR })
}

/**
 * 计算一根真实柱上的十二项经典公式之一。
 * @param instance - 已校验参数的指标；不属于本组时返回null。
 * @param candle - 当前真实OHLCV；资金流仅使用原成交量单位，COINM张数作为成交活跃度权重。
 * @param previous - 相邻真实前柱，首根为null。
 * @param state - 上一根不可变快照；未完成周期和零分母保留留白，明确约定的平盘中点除外。
 * @returns 独立的新快照和已完成预热的值；SKDJ定义为RSV→两级EMA→K的SMA，所有级别均使用完整均值种子。
 */
export function stepMomentum(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  if (!handles(instance)) return null
  const next = copyState(state)
  const values: FormulaValue[] = []
  switch (instance.kind) {
    case 'cci': {
      const { period } = instance.parameters
      const window = append(next, 'typical', typicalPrice(candle), period)
      if (window.length === period) {
        const average = mean(window)
        const deviation = mean(window.map(price => Math.abs(price - average)))
        values.push({ key: 'cci', value: deviation === 0 ? 0 : (typicalPrice(candle) - average) / (0.015 * deviation) })
      }
      break
    }
    case 'mfi': {
      if (previous === null) break
      const { period } = instance.parameters
      const price = typicalPrice(candle)
      const previousPrice = typicalPrice(previous)
      const flow = price * candle.volume.value
      const positive = append(next, 'positive', price > previousPrice ? flow : 0, period)
      const negative = append(next, 'negative', price < previousPrice ? flow : 0, period)
      if (positive.length === period) {
        const positiveSum = positive.reduce((sum, amount) => sum + amount, 0)
        const negativeSum = negative.reduce((sum, amount) => sum + amount, 0)
        const total = positiveSum + negativeSum
        values.push({ key: 'mfi', value: total === 0 ? 0 : 100 * positiveSum / total })
      }
      break
    }
    case 'wr': {
      const bounds = range(next, candle, instance.parameters.period)
      if (bounds !== null) values.push({ key: 'wr', value: bounds.high === bounds.low ? -50 : -100 * (bounds.high - candle.close) / (bounds.high - bounds.low) })
      break
    }
    case 'dmi':
    case 'adx':
      directional(next, candle, previous, instance.parameters.period, instance.parameters.signal, instance.kind === 'dmi', values)
      break
    case 'stoch-rsi': {
      if (previous === null) break
      const { period, stochPeriod, k, d } = instance.parameters
      const change = candle.close - previous.close
      const gain = smooth(next, 'gain', Math.max(change, 0), period, 1 / period)
      const loss = smooth(next, 'loss', Math.max(-change, 0), period, 1 / period)
      if (!gain.ready) break
      const current = relativeStrength(gain.value, loss.value)
      const window = append(next, 'rsi', current, stochPeriod)
      if (window.length < stochPeriod) break
      const high = Math.max(...window)
      const low = Math.min(...window)
      const stochastic = high === low ? 50 : 100 * (current - low) / (high - low)
      const kWindow = append(next, 'k', stochastic, k)
      if (kWindow.length < k) break
      const currentK = mean(kWindow)
      values.push({ key: 'k', value: currentK })
      const dWindow = append(next, 'd', currentK, d)
      if (dWindow.length === d) values.push({ key: 'd', value: mean(dWindow) })
      break
    }
    case 'skdj': {
      const { period, smooth: smoothing } = instance.parameters
      const bounds = range(next, candle, period)
      if (bounds === null) break
      const rsv = bounds.high === bounds.low ? 50 : 100 * (candle.close - bounds.low) / (bounds.high - bounds.low)
      const first = smooth(next, 'first', rsv, smoothing, 2 / (smoothing + 1))
      if (!first.ready) break
      const second = smooth(next, 'second', first.value, smoothing, 2 / (smoothing + 1))
      if (!second.ready) break
      values.push({ key: 'k', value: second.value })
      const window = append(next, 'd', second.value, smoothing)
      if (window.length === smoothing) values.push({ key: 'd', value: mean(window) })
      break
    }
    case 'ao': {
      const { fast, slow } = instance.parameters
      const window = append(next, 'middle', (candle.high + candle.low) / 2, slow)
      if (window.length === slow) {
        const current = mean(window.slice(-fast)) - mean(window)
        values.push({ key: 'ao', value: current, colorIndex: current >= 0 ? 0 : 1 })
      }
      break
    }
    case 'roc': {
      const { period } = instance.parameters
      const window = append(next, 'close', candle.close, period + 1)
      // append在正周期内至少保留当前根，首项由内部非空窗口保证存在。
      const oldClose = window[0] as number
      if (window.length === period + 1 && oldClose !== 0) values.push({ key: 'roc', value: 100 * (candle.close / oldClose - 1) })
      break
    }
    case 'volume-ratio': {
      const { period } = instance.parameters
      const previousVolumes = next.windows.volume
      if (previousVolumes?.length === period) {
        const baseline = mean(previousVolumes)
        if (baseline > 0) values.push({ key: 'volume-ratio', value: candle.volume.value / baseline })
      }
      append(next, 'volume', candle.volume.value, period)
      break
    }
    case 'cmf': {
      const { period } = instance.parameters
      const multiplier = candle.high === candle.low ? 0 : (2 * candle.close - candle.high - candle.low) / (candle.high - candle.low)
      const flows = append(next, 'flow', multiplier * candle.volume.value, period)
      const volumes = append(next, 'volume', candle.volume.value, period)
      const total = volumes.reduce((sum, amount) => sum + amount, 0)
      if (flows.length === period && total > 0) values.push({ key: 'cmf', value: flows.reduce((sum, amount) => sum + amount, 0) / total })
      break
    }
    case 'sar':
      parabolic(next, candle, previous, instance.parameters, values)
      break
    /* v8 ignore next 2 -- 封闭联合已穷尽，类型正确的调用无法进入此分支。 */
    default:
      return assertNever(instance)
  }
  return { state: next, values }
}
