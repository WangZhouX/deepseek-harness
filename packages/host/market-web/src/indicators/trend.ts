/** 超级趋势与吊灯止损的逐根纯计算。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { FormulaSample, FormulaState } from './runtime-types.ts'
import type { IndicatorInstance } from './types.ts'

function stepAtr(candle: MarketCandle, previous: MarketCandle | null, state: FormulaState, period: number): FormulaState {
  const range = previous === null
    ? candle.high - candle.low
    : Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close))
  const ranges = [...(state.windows.ranges ?? []), range].slice(-period)
  const previousAtr = state.values.atr
  const atr = previousAtr === undefined
    ? ranges.length === period ? ranges.reduce((sum, value) => sum + value, 0) / period : undefined
    : (previousAtr * (period - 1) + range) / period
  return {
    windows: { ...state.windows, ranges },
    values: atr === undefined ? { ...state.values } : { ...state.values, atr },
    counts: { ...state.counts, atr: ranges.length },
  }
}

function stepSupertrend(
  candle: MarketCandle,
  previousClose: number,
  state: FormulaState,
  atr: number,
  multiplier: number,
): FormulaSample {
  const middle = (candle.high + candle.low) / 2
  const baseUpper = middle + multiplier * atr
  const baseLower = middle - multiplier * atr
  const previousUpper = state.values.upper ?? baseUpper
  const previousLower = state.values.lower ?? baseLower
  const upper = baseUpper < previousUpper || previousClose > previousUpper ? baseUpper : previousUpper
  const lower = baseLower > previousLower || previousClose < previousLower ? baseLower : previousLower
  const previousDirection = state.values.direction
  const direction = previousDirection === undefined
    ? candle.close >= middle ? 'up' : 'down'
    : previousDirection > 0
      ? candle.close < lower ? 'down' : 'up'
      : candle.close > upper ? 'up' : 'down'
  return {
    state: { ...state, values: { ...state.values, upper, lower, direction: direction === 'up' ? 1 : -1 } },
    values: [{ key: 'supertrend', value: direction === 'up' ? lower : upper }],
    direction,
  }
}

function stepChandelier(
  candle: MarketCandle,
  previousClose: number,
  state: FormulaState,
  baseLong: number,
  baseShort: number,
): FormulaSample {
  const previousLong = state.values.long ?? baseLong
  const previousShort = state.values.short ?? baseShort
  const long = previousClose > previousLong ? Math.max(baseLong, previousLong) : baseLong
  const short = previousClose < previousShort ? Math.min(baseShort, previousShort) : baseShort
  const previousDirection = state.values.direction
  const direction = previousDirection === undefined || candle.close > previousShort
    ? 'up'
    : candle.close < previousLong ? 'down' : previousDirection > 0 ? 'up' : 'down'
  return {
    state: { ...state, values: { ...state.values, long, short, direction: direction === 'up' ? 1 : -1 } },
    values: [{ key: 'long', value: long }, { key: 'short', value: short }],
    direction,
  }
}

/**
 * 按指标种类计算当前柱并返回新的有界递推快照；预热期保留状态并输出空数值。
 * @param instance - 已校验的指标参数。
 * @param candle - 当前柱。
 * @param previous - 前一根柱，首根为null。
 * @param state - 前一根的只读快照。
 * @returns 趋势计算结果；其他种类返回null。
 */
export function stepTrend(
  instance: IndicatorInstance,
  candle: MarketCandle,
  previous: MarketCandle | null,
  state: FormulaState,
): FormulaSample | null {
  if (instance.kind !== 'supertrend' && instance.kind !== 'chandelier') return null
  const { period, multiplier } = instance.parameters
  const nextState = stepAtr(candle, previous, state, period)
  const atr = nextState.values.atr
  const previousClose = previous?.close ?? candle.close
  if (instance.kind === 'supertrend') {
    if (atr === undefined) return { state: nextState, values: [] }
    return stepSupertrend(candle, previousClose, nextState, atr, multiplier)
  }
  const highs = [...(state.windows.highs ?? []), candle.high].slice(-period)
  const lows = [...(state.windows.lows ?? []), candle.low].slice(-period)
  const extremaState = { ...nextState, windows: { ...nextState.windows, highs, lows } }
  if (atr === undefined) return { state: extremaState, values: [] }
  return stepChandelier(
    candle, previousClose, extremaState,
    Math.max(...highs) - multiplier * atr,
    Math.min(...lows) + multiplier * atr,
  )
}
