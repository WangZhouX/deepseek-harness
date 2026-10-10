/** 经典指标的逐根纯计算；状态由调用方保留并按确认柱重放。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { append, copyState, mean, publish, smooth, trueRange } from './formula-math.ts'
import type { FormulaSample, FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorInstance } from './types.ts'

const kinds = ['volume', 'ma', 'ema', 'boll', 'macd', 'kdj', 'rsi', 'atr', 'obv'] as const
type ClassicInstance = Extract<IndicatorInstance, { readonly kind: typeof kinds[number] }>

function handles(instance: IndicatorInstance): instance is ClassicInstance {
  return kinds.some(kind => kind === instance.kind)
}

/** 根据Wilder涨跌均值处理平盘和单边行情的RSI边界。 */
function relativeStrength(gain: number, loss: number): number {
  if (gain === 0 && loss === 0) return 50
  if (loss === 0) return 100
  if (gain === 0) return 0
  return 100 - 100 / (1 + gain / loss)
}

/**
 * 根据当前柱和前一状态计算一个经典指标。
 * @param instance - 已通过参数校验的指标实例。
 * @param candle - 当前待计算柱。
 * @param previous - 相邻前柱，首根为null。
 * @param state - 不可变的上一根公式状态。
 * @returns 新状态与已预热数值；特色指标返回null。
 */
export function stepClassic(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  if (!handles(instance)) return null
  const next = copyState(state)
  const values: FormulaValue[] = []
  switch (instance.kind) {
    case 'volume':
      values.push({ key: 'volume', value: candle.volume.value, colorIndex: candle.close >= candle.open ? 0 : 1 })
      break
    case 'ma': {
      const { period1, period2, period3 } = instance.parameters
      const window = append(next, 'close', candle.close, Math.max(period1, period2, period3))
      for (const [key, period] of [['ma1', period1], ['ma2', period2], ['ma3', period3]] as const) {
        if (window.length >= period) values.push({ key, value: mean(window.slice(-period)) })
      }
      break
    }
    case 'ema': {
      const { period1, period2 } = instance.parameters
      publish(values, 'ema1', smooth(next, 'ema1', candle.close, period1, 2 / (period1 + 1)))
      publish(values, 'ema2', smooth(next, 'ema2', candle.close, period2, 2 / (period2 + 1)))
      break
    }
    case 'boll': {
      const { period, multiplier } = instance.parameters
      const window = append(next, 'close', candle.close, period)
      if (window.length === period) {
        const middle = mean(window)
        const deviation = Math.sqrt(window.reduce((sum, close) => sum + (close - middle) ** 2, 0) / period) * multiplier
        values.push({ key: 'upper', value: middle + deviation }, { key: 'middle', value: middle }, { key: 'lower', value: middle - deviation })
      }
      break
    }
    case 'macd': {
      const { fast, slow, signal } = instance.parameters
      const fastAverage = smooth(next, 'fast', candle.close, fast, 2 / (fast + 1))
      const slowAverage = smooth(next, 'slow', candle.close, slow, 2 / (slow + 1))
      if (fastAverage.ready && slowAverage.ready) {
        const dif = fastAverage.value - slowAverage.value
        values.push({ key: 'dif', value: dif })
        const dea = smooth(next, 'dea', dif, signal, 2 / (signal + 1))
        if (dea.ready) values.push({ key: 'dea', value: dea.value }, { key: 'histogram', value: 2 * (dif - dea.value) })
      }
      break
    }
    case 'kdj': {
      const { period, k, d } = instance.parameters
      const highs = append(next, 'high', candle.high, period)
      const lows = append(next, 'low', candle.low, period)
      if (highs.length === period) {
        const high = Math.max(...highs)
        const low = Math.min(...lows)
        const rsv = high === low ? 50 : 100 * (candle.close - low) / (high - low)
        const previousK = next.values.k ?? 50
        const currentK = previousK + (rsv - previousK) / k
        const previousD = next.values.d ?? 50
        const currentD = previousD + (currentK - previousD) / d
        next.values.k = currentK
        next.values.d = currentD
        values.push({ key: 'k', value: currentK }, { key: 'd', value: currentD }, { key: 'j', value: 3 * currentK - 2 * currentD })
      }
      break
    }
    case 'rsi': {
      if (previous === null) break
      const { period } = instance.parameters
      const change = candle.close - previous.close
      const gain = smooth(next, 'gain', Math.max(change, 0), period, 1 / period)
      const loss = smooth(next, 'loss', Math.max(-change, 0), period, 1 / period)
      if (gain.ready) values.push({ key: 'rsi', value: relativeStrength(gain.value, loss.value) })
      break
    }
    case 'atr': {
      const { period } = instance.parameters
      const range = trueRange(candle, previous)
      publish(values, 'atr', smooth(next, 'atr', range, period, 1 / period))
      break
    }
    case 'obv': {
      const base = next.values.obv ?? 0
      const change = previous === null ? 0 : Math.sign(candle.close - previous.close) * candle.volume.value
      next.values.obv = base + change
      values.push({ key: 'obv', value: next.values.obv })
      break
    }
    /* v8 ignore next 2 -- IndicatorInstance的封闭联合已穷尽，类型正确的调用无法进入此分支。 */
    default:
      return assertNever(instance)
  }
  return { state: next, values }
}
