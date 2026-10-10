/** 经典动量、资金流和SAR的数值、预热与重算边界。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepMomentum } from '../src/indicators/classic-momentum.ts'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance, IndicatorSeriesKey } from '../src/indicators/types.ts'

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
    const result = stepMomentum(instance, current, previous, state)
    expect(result).not.toBeNull()
    expect(state).toEqual(before)
    expect(result!.state).not.toBe(state)
    state = result!.state
    previous = current
    return result!
  })
}
function value(sample: FormulaSample, key: IndicatorSeriesKey): number | undefined {
  return sample.values.find(item => item.key === key)?.value
}
function single(kind: 'cci' | 'mfi' | 'wr' | 'roc' | 'volume-ratio' | 'cmf', period: number): IndicatorInstance {
  return { ...style, kind, parameters: { period } }
}

describe('经典动量与资金流逐根计算', () => {
  it('不处理其它公式，保留调用方原状态', () => {
    const state = empty()
    expect(stepMomentum({ ...style, kind: 'volume', parameters: {} }, candle(1), null, state)).toBeNull()
    expect(state).toEqual(empty())
  })

  it('CCI按典型价的平均绝对偏差计算，窗口完整前留白', () => {
    const samples = run(single('cci', 3), [candle(1), candle(2), candle(3), candle(6)])
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'cci')).toBeCloseTo(100, 12)
    expect(value(samples[3]!, 'cci')).toBeCloseTo(100, 12)
    expect(value(run(single('cci', 2), [candle(2), candle(2)])[1]!, 'cci')).toBe(0)
  })

  it('MFI比较相邻典型价，平价既不计正流也不计负流，零流量输出0', () => {
    const samples = run(single('mfi', 2), [candle(1), candle(2), candle(1), candle(1), candle(3)])
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'mfi')).toBeCloseTo(200 / 3, 12)
    expect(value(samples[3]!, 'mfi')).toBe(0)
    expect(value(samples[4]!, 'mfi')).toBe(100)
    expect(value(run(single('mfi', 2), [candle(1), candle(1), candle(1)])[2]!, 'mfi')).toBe(0)
  })

  it('WR使用高低区间，完全平盘取中点-50', () => {
    const samples = run(single('wr', 2), [candle(2, { high: 4, low: 1 }), candle(3, { high: 5, low: 2 }), candle(4)])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'wr')).toBe(-50)
    expect(value(samples[2]!, 'wr')).toBeCloseTo(-100 / 3, 12)
    expect(value(run(single('wr', 1), [candle(2)])[0]!, 'wr')).toBe(-50)
  })

  it('DMI的方向差排他，DI和ADX分别完成Wilder种子后发布', () => {
    const instance: IndicatorInstance = { ...style, kind: 'dmi', parameters: { period: 2, signal: 2 } }
    const samples = run(instance, [candle(2, { high: 3, low: 1 }), candle(3, { high: 4, low: 2 }),
      candle(2, { high: 3, low: 1 }), candle(2, { high: 4, low: 0 }), candle(3, { high: 5, low: 1 })])
    expect(samples[1]!.values).toEqual([])
    expect(samples[2]!.values).toEqual([{ key: 'plusDI', value: 25 }, { key: 'minusDI', value: 25 }])
    expect(value(samples[3]!, 'plusDI')).toBeCloseTo(25 / 3, 12)
    expect(value(samples[3]!, 'minusDI')).toBeCloseTo(25 / 3, 12)
    expect(value(samples[3]!, 'adx')).toBe(0)
    expect(value(samples[4]!, 'adx')).toBeCloseTo(100 / 3, 12)
    const adx = run({ ...style, kind: 'adx', parameters: { period: 2, signal: 2 } },
      [1, 2, 3, 4].map(close => candle(close)))
    expect(adx[2]!.values).toEqual([])
    expect(adx[3]!.values).toEqual([{ key: 'adx', value: 100 }])
    const flat = run(instance, [1, 1, 1, 1].map(close => candle(close)))
    expect(flat[3]!.values).toEqual([{ key: 'plusDI', value: 0 }, { key: 'minusDI', value: 0 }, { key: 'adx', value: 0 }])
  })

  it('Stoch RSI依次预热RSI、随机区间、K、D，平盘和单边RSI不产生无穷值', () => {
    const instance: IndicatorInstance = { ...style, kind: 'stoch-rsi', parameters: { period: 2, stochPeriod: 2, k: 2, d: 2 } }
    const samples = run(instance, [1, 2, 3, 2, 1, 4].map(close => candle(close)))
    expect(samples[3]!.values).toEqual([])
    expect(samples[4]!.values).toEqual([{ key: 'k', value: 0 }])
    expect(samples[5]!.values).toEqual([{ key: 'k', value: 50 }, { key: 'd', value: 25 }])
    for (const closes of [[1, 1, 1, 1, 1, 1], [1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1]]) {
      expect(run(instance, closes.map(close => candle(close)))[5]!.values).toEqual([{ key: 'k', value: 50 }, { key: 'd', value: 50 }])
    }
  })

  it('SKDJ采用两级完整均值种子的EMA，再用K的简单均值计算D', () => {
    const instance: IndicatorInstance = { ...style, kind: 'skdj', parameters: { period: 2, smooth: 2 } }
    const samples = run(instance, [1, 2, 1, 2, 1, 2].map(close => candle(close)))
    expect(samples[2]!.values).toEqual([])
    expect(value(samples[3]!, 'k')).toBeCloseTo(200 / 3, 12)
    expect(value(samples[4]!, 'k')).toBeCloseTo(1100 / 27, 12)
    expect(value(samples[4]!, 'd')).toBeCloseTo(1450 / 27, 12)
    expect(run(instance, [1, 1, 1, 1, 1].map(close => candle(close)))[4]!.values).toEqual([{ key: 'k', value: 50 }, { key: 'd', value: 50 }])
  })

  it('AO使用高低中价，正负柱保留方向颜色', () => {
    const instance: IndicatorInstance = { ...style, kind: 'ao', parameters: { fast: 1, slow: 2 } }
    const samples = run(instance, [candle(1), candle(3, { high: 5, low: 1 }), candle(1)])
    expect(samples[0]!.values).toEqual([])
    expect(samples[1]!.values).toEqual([{ key: 'ao', value: 1, colorIndex: 0 }])
    expect(samples[2]!.values).toEqual([{ key: 'ao', value: -1, colorIndex: 1 }])
  })

  it('ROC比较恰好N根之前的收盘价，历史窗口只保留N+1根', () => {
    const samples = run(single('roc', 2), [1, 2, 3, 4, 2].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'roc')).toBe(200)
    expect(value(samples[3]!, 'roc')).toBe(100)
    expect(value(samples[4]!, 'roc')).toBeCloseTo(-100 / 3, 12)
    expect(samples[4]!.state.windows.close).toHaveLength(3)
  })

  it('ROC前值为0时留白，恢复正前值后继续计算', () => {
    const samples = run(single('roc', 2), [0, 1, 2, 3].map(close => candle(close)))
    expect(samples[2]!.values).toEqual([])
    expect(samples[3]!.values).toEqual([{ key: 'roc', value: 200 }])
    expect(run(single('roc', 1), [candle(0), candle(0)])[1]!.values).toEqual([])
  })

  it('量比以前N根成交量为基准，排除当前根且零基准留白', () => {
    const amounts = [10, 20, 60, 0, 0, 10]
    const samples = run(single('volume-ratio', 2), amounts.map(amount => candle(2, { volume: { value: amount, kind: 'contracts', unit: '张' } })))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'volume-ratio')).toBe(4)
    expect(value(samples[3]!, 'volume-ratio')).toBe(0)
    expect(value(samples[5]!, 'volume-ratio')).toBeUndefined()
  })

  it('CMF使用原成交量权重，高低相等时倍率为0，窗口总量0留白', () => {
    const instance = single('cmf', 2)
    const samples = run(instance, [candle(3, { high: 3, low: 1 }), candle(1, { high: 3, low: 1, volume: { value: 30, kind: 'base-asset', unit: 'BTC' } }), candle(2)])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'cmf')).toBe(-0.5)
    expect(value(samples[2]!, 'cmf')).toBe(-0.75)
    expect(run(instance, [candle(1, { volume: { value: 0, kind: 'base-asset', unit: 'BTC' } }),
      candle(1, { volume: { value: 0, kind: 'base-asset', unit: 'BTC' } })])[1]!.values).toEqual([])
  })

  it('当前柱修正从同一确认状态重算，不把暂定极值累加到确认状态', () => {
    const instance: IndicatorInstance = { ...style, kind: 'dmi', parameters: { period: 1, signal: 1 } }
    const previous = candle(2, { high: 3, low: 1 })
    const state = run(instance, [previous])[0]!.state
    const first = stepMomentum(instance, candle(3, { high: 4, low: 2 }), previous, state)!
    const corrected = stepMomentum(instance, candle(1, { high: 2, low: 0 }), previous, state)!
    expect(first.values).toEqual([{ key: 'plusDI', value: 50 }, { key: 'minusDI', value: 0 }, { key: 'adx', value: 100 }])
    expect(corrected.values).toEqual([{ key: 'plusDI', value: 0 }, { key: 'minusDI', value: 50 }, { key: 'adx', value: 100 }])
  })
})

describe('SAR逐根止损转向', () => {
  const instance: IndicatorInstance = { ...style, kind: 'sar', parameters: { start: 0.02, step: 0.02, maximum: 0.06 } }
  it('用两柱建立趋势，投影限制在前两根低点之下并递增加速因子', () => {
    const samples = run(instance, [candle(9, { high: 10, low: 8 }), candle(11, { high: 12, low: 9 }),
      candle(13, { high: 14, low: 10 }), candle(15, { high: 16, low: 11 }), candle(15, { high: 15.5, low: 12 })])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'sar')).toBe(8)
    expect(value(samples[2]!, 'sar')).toBe(8)
    expect(value(samples[3]!, 'sar')).toBeCloseTo(8.24, 12)
    expect(value(samples[4]!, 'sar')).toBeCloseTo(8.7056, 12)
    expect(samples[4]!.state.values.af).toBe(0.06)
  })

  it('下破投影值时反转到前极值，加速因子复位，随后可以重新向上反转', () => {
    const samples = run(instance, [candle(9, { high: 10, low: 8 }), candle(11, { high: 12, low: 9 }),
      candle(7, { high: 11, low: 6 }), candle(5, { high: 9, low: 4 }), candle(5, { high: 8, low: 4 }),
      candle(14, { high: 15, low: 5 }), candle(17, { high: 18, low: 7 })])
    expect(value(samples[2]!, 'sar')).toBe(12)
    expect(samples[2]!.state.values.af).toBe(0.02)
    expect(value(samples[3]!, 'sar')).toBe(12)
    expect(value(samples[4]!, 'sar')).toBeCloseTo(11.68, 12)
    expect(value(samples[5]!, 'sar')).toBe(4)
    expect(samples[5]!.state.values.af).toBe(0.02)
    expect(value(samples[6]!, 'sar')).toBe(4)
  })

  it('初始下行取两根最高点并限制在前两柱高点之上；平盘种子保持有限值', () => {
    const down = run(instance, [candle(11, { high: 12, low: 10 }), candle(9, { high: 11, low: 8 }),
      candle(7, { high: 10, low: 6 }), candle(6, { high: 9, low: 5 })])
    expect(value(down[1]!, 'sar')).toBe(12)
    expect(value(down[2]!, 'sar')).toBe(12)
    expect(value(down[3]!, 'sar')).toBeCloseTo(11.76, 12)
    expect(run(instance, [candle(1), candle(1), candle(1)])[2]!.values).toEqual([{ key: 'sar', value: 1 }])
  })

  it('外包柱反转包含当前极值，随后恰好触及SAR不算穿越', () => {
    const samples = run(instance, [candle(9, { high: 10, low: 8 }), candle(11, { high: 12, low: 9 }),
      candle(12, { high: 20, low: 7 }), candle(9, { high: 19, low: 6 }), candle(9, { high: 20, low: 6 })])
    expect(samples[2]!.values).toEqual([{ key: 'sar', value: 20 }])
    expect(samples[2]!.state.values.ep).toBe(7)
    expect(samples[2]!.state.values.af).toBe(0.02)
    expect(samples[3]!.values).toEqual([{ key: 'sar', value: 20 }])
    expect(samples[4]!.values).toEqual([{ key: 'sar', value: 20 }])
    expect(samples[4]!.state.values.direction).toBe(-1)
    expect(samples[4]!.state.values.af).toBe(0.04)
  })
})
