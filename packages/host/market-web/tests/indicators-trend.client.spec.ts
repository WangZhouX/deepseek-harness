/** 超级趋势与吊灯止损的逐根数值、严格翻转和有界快照。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { describe, expect, it } from 'vitest'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import { stepTrend } from '../src/indicators/trend.ts'
import type { IndicatorInstance } from '../src/indicators/types.ts'

function instance(kind: 'supertrend' | 'chandelier', period: number, multiplier: number): IndicatorInstance {
  return { kind, parameters: { period, multiplier }, visible: true, colors: ['#fff'], lineWidth: 1 }
}

function candle(high: number, low: number, close: number): MarketCandle {
  return {
    openTime: 0, closeTime: 59_999, open: close, high, low, close,
    volume: { value: 1, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null,
  }
}

function sequence(config: IndicatorInstance, candles: readonly MarketCandle[]): FormulaSample[] {
  let state: FormulaState = { windows: {}, values: {}, counts: {} }
  let previous: MarketCandle | null = null
  return candles.map((current) => {
    const sample = stepTrend(config, current, previous, state)
    if (sample === null) throw new Error('趋势指标必须返回状态快照')
    state = sample.state
    for (const window of Object.values(state.windows)) Object.freeze(window)
    Object.freeze(state.windows)
    Object.freeze(state.values)
    Object.freeze(state.counts)
    Object.freeze(state)
    previous = current
    return sample
  })
}

function plotted(samples: readonly FormulaSample[]) {
  return samples.map(sample => ({ values: sample.values, direction: sample.direction }))
}

describe('逐根趋势公式', () => {
  it('其他种类交由其公式模块处理', () => {
    const config: IndicatorInstance = {
      kind: 'volume', parameters: {}, visible: true, colors: ['#fff'], lineWidth: 1,
    }
    expect(stepTrend(config, candle(12, 8, 10), null, { windows: {}, values: {}, counts: {} })).toBeNull()
  })

  it('超级趋势以首N个TR均值预热，随后使用Wilder递推和最终轨翻转', () => {
    const samples = sequence(instance('supertrend', 2, 1), [
      candle(12, 8, 11), candle(14, 10, 13), candle(17, 13, 16), candle(12, 8, 9),
      candle(14, 10, 12), candle(19, 15, 18), candle(23, 19, 20),
    ])
    expect(plotted(samples)).toEqual([
      { values: [], direction: undefined },
      { values: [{ key: 'supertrend', value: 8 }], direction: 'up' },
      { values: [{ key: 'supertrend', value: 11 }], direction: 'up' },
      { values: [{ key: 'supertrend', value: 16 }], direction: 'down' },
      { values: [{ key: 'supertrend', value: 16 }], direction: 'down' },
      { values: [{ key: 'supertrend', value: 10.75 }], direction: 'up' },
      { values: [{ key: 'supertrend', value: 15.375 }], direction: 'up' },
    ])
  })

  it('超级趋势首次按中价定向，等于最终轨和前轨不触发严格翻转或重置', () => {
    expect(plotted(sequence(instance('supertrend', 1, 1), [candle(12, 8, 9)])))
      .toEqual([{ values: [{ key: 'supertrend', value: 14 }], direction: 'down' }])
    expect(plotted(sequence(instance('supertrend', 1, 0.5), [
      candle(12, 8, 10), candle(10, 8, 8), candle(10, 6, 6), candle(12, 10, 10), candle(13, 11, 12),
    ]))).toEqual([
      { values: [{ key: 'supertrend', value: 8 }], direction: 'up' },
      { values: [{ key: 'supertrend', value: 8 }], direction: 'up' },
      { values: [{ key: 'supertrend', value: 10 }], direction: 'down' },
      { values: [{ key: 'supertrend', value: 10 }], direction: 'down' },
      { values: [{ key: 'supertrend', value: 10.5 }], direction: 'up' },
    ])
  })

  it.each(['supertrend', 'chandelier'] as const)('%s 以不同TR的前三根均值作种子，之后才递推', (kind) => {
    const samples = sequence(instance(kind, 3, 1), [
      candle(11, 9, 10), candle(14, 10, 12), candle(18, 10, 16), candle(20, 16, 19),
    ])
    expect(samples[0]?.values).toEqual([])
    expect(samples[1]?.values).toEqual([])
    expect(samples[2]?.values[0]?.value).toBeCloseTo(kind === 'supertrend' ? 28 / 3 : 40 / 3)
    expect(samples[3]?.values[0]?.value).toBeCloseTo(kind === 'supertrend' ? 122 / 9 : 140 / 9)
  })

  it('吊灯止损用周期高低点和Wilder ATR，并以前收盘递推两条止损', () => {
    expect(plotted(sequence(instance('chandelier', 2, 1), [
      candle(12, 8, 11), candle(14, 10, 13), candle(17, 13, 16), candle(12, 8, 9),
      candle(14, 10, 12), candle(19, 15, 18), candle(23, 19, 20),
    ]))).toEqual([
      { values: [], direction: undefined },
      { values: [{ key: 'long', value: 10 }, { key: 'short', value: 12 }], direction: 'up' },
      { values: [{ key: 'long', value: 13 }, { key: 'short', value: 14 }], direction: 'up' },
      { values: [{ key: 'long', value: 13 }, { key: 'short', value: 14 }], direction: 'down' },
      { values: [{ key: 'long', value: 8.5 }, { key: 'short', value: 13.5 }], direction: 'down' },
      { values: [{ key: 'long', value: 12.75 }, { key: 'short', value: 13.5 }], direction: 'up' },
      { values: [{ key: 'long', value: 17.375 }, { key: 'short', value: 20.625 }], direction: 'up' },
    ])
  })

  it('吊灯止损首次为多，等于前止损保留方向，并用前止损而非当前线翻转', () => {
    expect(plotted(sequence(instance('chandelier', 1, 0.5), [
      candle(12, 8, 10), candle(12, 8, 10), candle(10, 6, 6), candle(8, 4, 8), candle(10, 8, 9),
    ]))).toEqual([
      { values: [{ key: 'long', value: 10 }, { key: 'short', value: 10 }], direction: 'up' },
      { values: [{ key: 'long', value: 10 }, { key: 'short', value: 10 }], direction: 'up' },
      { values: [{ key: 'long', value: 8 }, { key: 'short', value: 8 }], direction: 'down' },
      { values: [{ key: 'long', value: 6 }, { key: 'short', value: 6 }], direction: 'down' },
      { values: [{ key: 'long', value: 9 }, { key: 'short', value: 9 }], direction: 'up' },
    ])
    expect(plotted(sequence(instance('chandelier', 1, 0.5), [candle(12, 8, 10), candle(10, 8, 8)])))
      .toEqual([
        { values: [{ key: 'long', value: 10 }, { key: 'short', value: 10 }], direction: 'up' },
        { values: [{ key: 'long', value: 9 }, { key: 'short', value: 9 }], direction: 'down' },
      ])
    expect(plotted(sequence(instance('chandelier', 1, 0.5), [candle(12, 8, 10), candle(14, 12, 14)])))
      .toEqual([
        { values: [{ key: 'long', value: 10 }, { key: 'short', value: 10 }], direction: 'up' },
        { values: [{ key: 'long', value: 12 }, { key: 'short', value: 14 }], direction: 'up' },
      ])
  })

  it('吊灯止损在前两条止损交叉时优先翻多', () => {
    expect(plotted(sequence(instance('chandelier', 1, 0.1), [
      candle(20, 0, 10), candle(1, 0, 0), candle(20, 0, 0), candle(20, 0, 10),
    ]))).toEqual([
      { values: [{ key: 'long', value: 18 }, { key: 'short', value: 2 }], direction: 'up' },
      { values: [{ key: 'long', value: 0 }, { key: 'short', value: 1 }], direction: 'down' },
      { values: [{ key: 'long', value: 18 }, { key: 'short', value: 1 }], direction: 'down' },
      { values: [{ key: 'long', value: 18 }, { key: 'short', value: 1 }], direction: 'up' },
    ])
  })

  it.each(['supertrend', 'chandelier'] as const)('%s 不修改输入状态，窗口不会超过周期', (kind) => {
    const state: FormulaState = Object.freeze({
      windows: Object.freeze({}), values: Object.freeze({}), counts: Object.freeze({}),
    })
    const first = stepTrend(instance(kind, 2, 1), candle(12, 8, 10), null, state)
    expect(first?.state).not.toBe(state)
    expect(first?.state.windows).not.toBe(state.windows)
    expect(first?.state.values).not.toBe(state.values)
    expect(first?.state.counts).not.toBe(state.counts)
    expect(state).toEqual({ windows: {}, values: {}, counts: {} })
    const samples = sequence(instance(kind, 2, 1), Array.from({ length: 12 }, () => candle(12, 8, 10)))
    const last = samples.at(-1)
    expect(last).toBeDefined()
    expect(Object.values(last?.state.windows ?? {}).every(window => window !== undefined && window.length <= 2)).toBe(true)
    expect(Object.values(last?.state.counts ?? {}).every(count => count !== undefined && count <= 2)).toBe(true)
  })
})
