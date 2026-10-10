/** 真实UTC日成交累计和收盘后形成的价格缺口。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { FormulaSample, FormulaState } from './runtime-types.ts'
import type { IndicatorInstance, IndicatorRegion } from './types.ts'

function cumulative(candle: MarketCandle, previous: MarketCandle | null, state: FormulaState): FormulaSample {
  const day = Math.floor(candle.openTime / 86_400_000) * 86_400_000
  const sameDay = state.values.day === day
  const complete = (sameDay ? state.values.complete === 1 && previous?.closeTime === candle.openTime - 1 : candle.openTime === day)
    && candle.quoteVolume !== null
  const previousVolume = state.values.volume ?? 0
  const previousQuote = state.values.quote ?? 0
  const volume = (sameDay ? previousVolume : 0) + candle.volume.value
  const quote = (sameDay ? previousQuote : 0) + (candle.quoteVolume?.value ?? 0)
  return {
    state: { windows: {}, counts: {}, values: { day, volume, quote, complete: complete ? 1 : 0 } },
    values: complete && volume > 0 ? [{ key: 'vwap', value: quote / volume }] : [],
  }
}

function extendRegion(region: IndicatorRegion, candle: MarketCandle): IndicatorRegion {
  if (region.status === 'filled') return region
  const filled = region.direction === 'up' ? candle.low <= region.lower : candle.high >= region.upper
  const touched = region.direction === 'up' ? candle.low <= region.upper : candle.high >= region.lower
  return { ...region, to: candle.closeTime + 1, status: filled ? 'filled' : touched ? 'touched' : region.status }
}

function gaps(candle: MarketCandle, previous: MarketCandle | null, state: FormulaState, now: number, maxRegions: number): FormulaSample {
  const regions = (state.regions ?? []).map(region => extendRegion(region, candle))
  const contiguous = previous === null || previous.closeTime + 1 === candle.openTime
  const highs = contiguous ? state.windows.highs ?? [] : []
  const lows = contiguous ? state.windows.lows ?? [] : []
  const firstHigh = highs.length === 2 ? highs[0] : undefined
  const firstLow = lows.length === 2 ? lows[0] : undefined
  const confirmedAt = candle.closeTime + 1
  if (confirmedAt <= now) {
    if (firstHigh !== undefined && firstLow !== undefined && (candle.low > firstHigh || candle.high < firstLow)) {
      const up = candle.low > firstHigh
      regions.push({ from: candle.openTime, to: confirmedAt, lower: up ? firstHigh : candle.high,
        upper: up ? candle.low : firstLow, direction: up ? 'up' : 'down', confirmedAt, status: 'open' })
    }
    return { state: {
      values: {}, counts: { processed: (state.counts.processed ?? 0) + 1 },
      windows: { highs: [...highs, candle.high].slice(-2), lows: [...lows, candle.low].slice(-2) }, regions: regions.slice(-maxRegions),
    }, values: [] }
  }
  return { state: { ...state, regions }, values: [] }
}

/**
 * 从前一状态计算VWAP或缺口；其他指标交由对应公式模块处理。
 * @param instance - 已校验的指标参数。
 * @param candle - 当前真实柱。
 * @param previous - 前一真实柱。
 * @param state - 裁剪前或前柱的不可变状态。
 * @param now - 当前可观察的UTC毫秒时间。
 * @param maxRegions - 允许保存的最大缺口数。
 * @returns 新状态及本柱数值；非本模块指标返回null。
 */
export function stepAnchored(
  instance: IndicatorInstance, candle: MarketCandle, previous: MarketCandle | null,
  state: FormulaState, now: number, maxRegions: number,
): FormulaSample | null {
  if (instance.kind !== 'vwap' && instance.kind !== 'fvg') return null
  switch (instance.kind) {
    case 'vwap': return cumulative(candle, previous, state)
    case 'fvg': return gaps(candle, previous, state, now, maxRegions)
    /* v8 ignore next -- 已校验的闭合指标种类由TypeScript穷尽检查。 */
    default: return assertNever(instance)
  }
}
