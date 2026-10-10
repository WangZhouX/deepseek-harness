/** 经典指标的独立数值、预热边界和不可变状态回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepClassic } from '../src/indicators/classic.ts'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance, IndicatorParametersMap, IndicatorSeriesKey } from '../src/indicators/types.ts'

const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
function candle(close: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: 0, closeTime: 59_999, open: close, high: close, low: close, close,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null, ...fields }
}
function empty(): FormulaState { return { windows: {}, values: {}, counts: {} } }
function run(instance: IndicatorInstance, candles: readonly MarketCandle[]): FormulaSample[] {
  let state = empty()
  let previous: MarketCandle | null = null
  return candles.map((current) => {
    const before = structuredClone(state)
    Object.freeze(state)
    Object.freeze(state.windows)
    Object.freeze(state.values)
    Object.freeze(state.counts)
    for (const window of Object.values(state.windows)) Object.freeze(window)
    const sample = stepClassic(instance, current, previous, state)
    expect(sample).not.toBeNull()
    expect(state).toEqual(before)
    expect(sample!.state).not.toBe(state)
    state = sample!.state
    previous = current
    return sample!
  })
}
function value(sample: FormulaSample, key: IndicatorSeriesKey): number | undefined {
  return sample.values.find(item => item.key === key)?.value
}
function single(kind: 'rsi' | 'atr', period: number): IndicatorInstance {
  return { ...style, kind, parameters: { period } }
}

describe('逐根经典指标', () => {
  it('成交量保留原单位数值并按当前柱涨跌逐点着色', () => {
    const samples = run({ ...style, kind: 'volume', parameters: {} }, [candle(2, { open: 1 }), candle(1, { open: 2 }), candle(1)])
    expect(samples.map(sample => sample.values)).toEqual([
      [{ key: 'volume', value: 10, colorIndex: 0 }], [{ key: 'volume', value: 10, colorIndex: 1 }], [{ key: 'volume', value: 10, colorIndex: 0 }],
    ])
  })

  it('MA三条线分别预热并只保留最大周期窗口', () => {
    const samples = run({ ...style, kind: 'ma', parameters: { period1: 2, period2: 3, period3: 4 } }, [1, 2, 3, 4, 5].map(close => candle(close)))
    expect(samples[0]!.values).toEqual([])
    expect(samples[1]!.values).toEqual([{ key: 'ma1', value: 1.5 }])
    expect(samples[2]!.values).toEqual([{ key: 'ma1', value: 2.5 }, { key: 'ma2', value: 2 }])
    expect(samples[4]!.values).toEqual([{ key: 'ma1', value: 4.5 }, { key: 'ma2', value: 4 }, { key: 'ma3', value: 3.5 }])
    expect(Object.values(samples[4]!.state.windows).every(window => window !== undefined && window.length <= 4)).toBe(true)
  })

  it('EMA以各自完整周期均值为种子，后续指数递推', () => {
    const samples = run({ ...style, kind: 'ema', parameters: { period1: 2, period2: 3 } }, [1, 2, 3, 8].map(close => candle(close)))
    expect(samples[0]!.values).toEqual([])
    expect(samples[1]!.values).toEqual([{ key: 'ema1', value: 1.5 }])
    expect(value(samples[3]!, 'ema1')).toBeCloseTo(37 / 6, 12)
    expect(value(samples[3]!, 'ema2')).toBe(5)
    expect(Object.values(samples[3]!.state.windows).every(window => window !== undefined && window.length <= 3)).toBe(true)
  })

  it('BOLL采用总体标准差，预热留白并允许零波动三轨重合', () => {
    const instance: IndicatorInstance = { ...style, kind: 'boll', parameters: { period: 3, multiplier: 2 } }
    const samples = run(instance, [1, 2, 3, 4].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'middle')).toBe(2)
    expect(value(samples[2]!, 'upper')).toBeCloseTo(2 + 2 * Math.sqrt(2 / 3), 12)
    expect(value(samples[2]!, 'lower')).toBeCloseTo(2 - 2 * Math.sqrt(2 / 3), 12)
    expect(value(samples[3]!, 'middle')).toBe(3)
    const flat = run(instance, [2, 2, 2].map(close => candle(close)))[2]!
    expect(flat.values.map(item => item.value)).toEqual([2, 2, 2])
  })

  it('MACD先发布DIF，DEA以有效DIF均值设种，柱为差值的两倍', () => {
    const samples = run({ ...style, kind: 'macd', parameters: { fast: 2, slow: 3, signal: 2 } }, [1, 2, 3, 8, 4].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(samples[2]!.values).toEqual([{ key: 'dif', value: 0.5 }])
    expect(value(samples[3]!, 'dif')).toBeCloseTo(7 / 6, 12)
    expect(value(samples[3]!, 'dea')).toBeCloseTo(5 / 6, 12)
    expect(value(samples[3]!, 'histogram')).toBeCloseTo(2 / 3, 12)
    expect(value(samples[4]!, 'dif')).toBeCloseTo(2 / 9, 12)
    expect(value(samples[4]!, 'dea')).toBeCloseTo(23 / 54, 12)
    expect(value(samples[4]!, 'histogram')).toBeCloseTo(-11 / 27, 12)
  })

  it('KDJ在完整高低窗口后从50递推，平价RSV取50且J不裁剪', () => {
    const parameters: IndicatorParametersMap['kdj'] = { period: 2, k: 3, d: 3 }
    const samples = run({ ...style, kind: 'kdj', parameters }, [candle(1), candle(3), candle(1, { high: 2, low: 0 })])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'k')).toBeCloseTo(200 / 3, 12)
    expect(value(samples[1]!, 'd')).toBeCloseTo(500 / 9, 12)
    expect(value(samples[1]!, 'j')).toBeCloseTo(800 / 9, 12)
    expect(value(samples[2]!, 'k')).toBeCloseTo(500 / 9, 12)
    expect(value(samples[2]!, 'd')).toBeCloseTo(500 / 9, 12)
    const flat = run({ ...style, kind: 'kdj', parameters }, [candle(4), candle(4)])[1]!
    expect(flat.values.map(item => item.value)).toEqual([50, 50, 50])
    const unbounded = run({ ...style, kind: 'kdj', parameters: { period: 2, k: 1, d: 9 } }, [candle(1), candle(3)])[1]!
    expect(value(unbounded, 'j')).toBeGreaterThan(100)
    expect(Object.values(samples[2]!.state.windows).every(window => window !== undefined && window.length <= 2)).toBe(true)
  })

  it('RSI需要N个相邻差值并在种子后使用Wilder平滑', () => {
    const samples = run(single('rsi', 2), [1, 3, 2, 6].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'rsi')).toBeCloseTo(200 / 3, 12)
    expect(value(samples[3]!, 'rsi')).toBeCloseTo(1000 / 11, 12)
  })

  it('RSI明确区分零涨跌、只涨和只跌', () => {
    for (const [closes, expected] of [[[2, 2, 2], 50], [[1, 2, 3], 100], [[3, 2, 1], 0]] as const) {
      expect(value(run(single('rsi', 2), closes.map(close => candle(close)))[2]!, 'rsi')).toBe(expected)
    }
  })

  it('ATR首根TR取高低差，跳空取前收差，种子后Wilder递推', () => {
    const samples = run(single('atr', 2), [candle(1, { high: 3, low: 0 }), candle(4, { high: 5, low: 3 }), candle(2, { high: 3, low: 1 })])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'atr')).toBe(3.5)
    expect(value(samples[2]!, 'atr')).toBe(3.25)
  })

  it('OBV从固定锚点零开始，之后按当根成交量涨加跌减平收不变', () => {
    const samples = run({ ...style, kind: 'obv', parameters: {} }, [candle(1), candle(2), candle(1, { volume: { value: 4, kind: 'base-asset', unit: 'BTC' } }), candle(1)])
    expect(samples.map(sample => value(sample, 'obv'))).toEqual([0, 10, 6, 6])
  })

  it('OBV保留引擎为历史前插逆推的首根种子', () => {
    const sample = stepClassic({ ...style, kind: 'obv', parameters: {} }, candle(1), null,
      { windows: {}, counts: {}, values: { obv: -20 } })!
    expect(value(sample, 'obv')).toBe(-20)
    expect(sample.state.values.obv).toBe(-20)
  })

  it('特色指标由其自己的公式处理，经典分派返回null', () => {
    const instances: IndicatorInstance[] = [
      { ...style, kind: 'vwap', parameters: {} },
      { ...style, kind: 'supertrend', parameters: { period: 10, multiplier: 3 } },
      { ...style, kind: 'fvg', parameters: {} },
      { ...style, kind: 'chandelier', parameters: { period: 22, multiplier: 3 } },
      { ...style, kind: 'previous-levels', parameters: { period: '1d' } },
      { ...style, kind: 'higher-candles', parameters: { period: '1h' } },
    ]
    for (const instance of instances) expect(stepClassic(instance, candle(1), null, empty())).toBeNull()
  })
})
