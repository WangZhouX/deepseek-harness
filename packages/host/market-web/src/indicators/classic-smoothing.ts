/** 逐根均线与价格通道；多级公式仅向下级传递已完成预热的数值。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { append, copyState, mean, publish, smooth, trueRange } from './formula-math.ts'
import type { MutableFormulaState } from './formula-math.ts'
import type { FormulaSample, FormulaState, FormulaValue } from './runtime-types.ts'
import type { IndicatorInstance } from './types.ts'

const gmmaPeriods = [
  ['gmma1', 3], ['gmma2', 5], ['gmma3', 8], ['gmma4', 10], ['gmma5', 12], ['gmma6', 15],
  ['gmma7', 30], ['gmma8', 35], ['gmma9', 40], ['gmma10', 45], ['gmma11', 50], ['gmma12', 60],
] as const

/** 权重从最旧的1递增到最新的N，输入已取得完整窗口。 */
function weighted(window: readonly number[]): number {
  return window.reduce((sum, value, index) => sum + value * (index + 1), 0) / (window.length * (window.length + 1) / 2)
}

/** 发布对称通道的三条轨道，中线与宽度均已完成预热。 */
function channel(values: FormulaValue[], middle: number, width: number): void {
  values.push({ key: 'upper', value: middle + width }, { key: 'middle', value: middle }, { key: 'lower', value: middle - width })
}

/** 完整窗口的高低价中点；缺少周期数据时保留空值。 */
function midpoint(highs: readonly number[], lows: readonly number[], period: number): number | undefined {
  return highs.length >= period ? (Math.max(...highs.slice(-period)) + Math.min(...lows.slice(-period))) / 2 : undefined
}

/** 以x=0…N−1拟合收盘价，返回末端值和对拟合线的总体残差标准差。 */
function regression(window: readonly number[]): { middle: number; deviation: number } {
  const centerX = (window.length - 1) / 2
  const centerY = mean(window)
  let covariance = 0
  let variance = 0
  for (const [index, close] of window.entries()) {
    covariance += (index - centerX) * (close - centerY)
    variance += (index - centerX) ** 2
  }
  const slope = variance === 0 ? 0 : covariance / variance
  const middle = centerY + slope * centerX
  const residual = window.reduce((sum, close, index) => sum + (close - (centerY + slope * (index - centerX))) ** 2, 0)
  return { middle, deviation: Math.sqrt(residual / window.length) }
}

/** 分别预热中线和Wilder波幅；两个周期都完整后才发布通道。 */
function atrChannel(
  instance: Extract<IndicatorInstance, { kind: 'atr-channel' | 'keltner' }>,
  candle: MarketCandle,
  previous: MarketCandle | null,
  next: MutableFormulaState,
  values: FormulaValue[],
): void {
  const { period, atrPeriod, multiplier } = instance.parameters
  const atr = smooth(next, 'atr', trueRange(candle, previous), atrPeriod, 1 / atrPeriod)
  let middle: number | undefined
  if (instance.kind === 'keltner') {
    const average = smooth(next, 'middle', candle.close, period, 2 / (period + 1))
    if (average.ready) middle = average.value
  } else {
    const closes = append(next, 'close', candle.close, period)
    if (closes.length === period) middle = mean(closes)
  }
  if (middle !== undefined && atr.ready) channel(values, middle, atr.value * multiplier)
}

/**
 * 计算一根均线或通道数据；一目均衡表的曲线位移由引擎按真实柱索引投影。
 * @param instance - 已通过目录参数校验的指标实例。
 * @param candle - 当前真实K线。
 * @param previous - 相邻前柱，首根为null。
 * @param state - 前一步不可变的有界计算状态。
 * @returns 新状态和已预热数值；其他种类返回null。
 */
export function stepSmoothing(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  const next = copyState(state)
  const values: FormulaValue[] = []
  switch (instance.kind) {
    case 'bbi': {
      const { period1, period2, period3, period4 } = instance.parameters
      const periods = [period1, period2, period3, period4]
      const period = Math.max(...periods)
      const closes = append(next, 'close', candle.close, period)
      if (closes.length === period) values.push({ key: 'bbi', value: mean(periods.map(length => mean(closes.slice(-length)))) })
      break
    }
    case 'sma': {
      const { period } = instance.parameters
      const closes = append(next, 'close', candle.close, period)
      if (closes.length === period) values.push({ key: 'sma', value: mean(closes) })
      break
    }
    case 'hma': {
      const { period } = instance.parameters
      const halfPeriod = Math.max(1, Math.floor(period / 2))
      const rootPeriod = Math.max(1, Math.round(Math.sqrt(period)))
      const closes = append(next, 'close', candle.close, period)
      if (closes.length === period) {
        const difference = 2 * weighted(closes.slice(-halfPeriod)) - weighted(closes)
        const differences = append(next, 'difference', difference, rootPeriod)
        if (differences.length === rootPeriod) values.push({ key: 'hma', value: weighted(differences) })
      }
      break
    }
    case 'gmma':
      for (const [key, period] of gmmaPeriods) publish(values, key, smooth(next, key, candle.close, period, 2 / (period + 1)))
      break
    case 'tma': {
      const { period } = instance.parameters
      const firstPeriod = Math.ceil((period + 1) / 2)
      const secondPeriod = Math.floor((period + 1) / 2)
      const closes = append(next, 'close', candle.close, firstPeriod)
      if (closes.length === firstPeriod) {
        const averages = append(next, 'average', mean(closes), secondPeriod)
        if (averages.length === secondPeriod) values.push({ key: 'tma', value: mean(averages) })
      }
      break
    }
    case 'atr-channel':
    case 'keltner':
      atrChannel(instance, candle, previous, next, values)
      break
    case 'donchian': {
      const { period } = instance.parameters
      const highs = append(next, 'high', candle.high, period)
      const lows = append(next, 'low', candle.low, period)
      if (highs.length === period) {
        const upper = Math.max(...highs)
        const lower = Math.min(...lows)
        channel(values, (upper + lower) / 2, (upper - lower) / 2)
      }
      break
    }
    case 'linreg-channel': {
      const { period, multiplier } = instance.parameters
      const closes = append(next, 'close', candle.close, period)
      if (closes.length === period) {
        const { middle, deviation } = regression(closes)
        channel(values, middle, deviation * multiplier)
      }
      break
    }
    case 'nw-envelope': {
      const { period, bandwidth, multiplier } = instance.parameters
      const closes = append(next, 'close', candle.close, period)
      if (closes.length === period) {
        let weightedClose = 0
        let weightTotal = 0
        for (const [index, close] of closes.entries()) {
          const distance = closes.length - 1 - index
          const weight = Math.exp(-(distance ** 2) / (2 * bandwidth ** 2))
          weightedClose += close * weight
          weightTotal += weight
        }
        const middle = weightedClose / weightTotal
        const residuals = append(next, 'residual', Math.abs(candle.close - middle), period)
        if (residuals.length === period) channel(values, middle, mean(residuals) * multiplier)
      }
      break
    }
    case 'ichimoku': {
      const { conversion, base, span } = instance.parameters
      const period = Math.max(conversion, base, span)
      const highs = append(next, 'high', candle.high, period)
      const lows = append(next, 'low', candle.low, period)
      const tenkan = midpoint(highs, lows, conversion)
      const kijun = midpoint(highs, lows, base)
      const senkouB = midpoint(highs, lows, span)
      if (tenkan !== undefined) values.push({ key: 'tenkan', value: tenkan })
      if (kijun !== undefined) values.push({ key: 'kijun', value: kijun })
      if (tenkan !== undefined && kijun !== undefined) values.push({ key: 'senkouA', value: (tenkan + kijun) / 2 })
      if (senkouB !== undefined) values.push({ key: 'senkouB', value: senkouB })
      values.push({ key: 'chikou', value: candle.close })
      break
    }
    default:
      return null
  }
  return { state: next, values }
}
