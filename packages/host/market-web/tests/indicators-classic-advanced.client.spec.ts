/** 高级经典指标的独立数值、完整种子、平盘与逐根重放回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepAdvanced } from '../src/indicators/classic-advanced.ts'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance, IndicatorSeriesKey } from '../src/indicators/types.ts'

const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const empty = (): FormulaState => ({ windows: {}, values: {}, counts: {} })
function candle(close: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: 0, closeTime: 59_999, open: close, high: close, low: close, close,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null, ...fields }
}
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
    const sample = stepAdvanced(instance, current, previous, state)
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

describe('高级经典指标逐根计算', () => {
  it('Fisher完整窗口后从零递推，触发线为上一根值', () => {
    const instance: IndicatorInstance = { ...style, kind: 'fisher', parameters: { period: 2 } }
    const samples = run(instance, [1, 3, 1].map(close => candle(close)))
    expect(samples[0]!.values).toEqual([])
    const first = Math.atanh(0.33)
    expect(value(samples[1]!, 'fisher')).toBeCloseTo(first, 12)
    expect(value(samples[1]!, 'trigger')).toBe(0)
    expect(value(samples[2]!, 'fisher')).toBeCloseTo(Math.atanh(-0.1089) + 0.5 * first, 12)
    expect(value(samples[2]!, 'trigger')).toBeCloseTo(first, 12)
    expect(run(instance, [2, 2, 2].map(close => candle(close)))[2]!.values.map(item => item.value)).toEqual([0, 0])
  })

  it('Fisher上涨下跌极值均裁剪到安全域，长序列仍有限', () => {
    const instance: IndicatorInstance = { ...style, kind: 'fisher', parameters: { period: 2 } }
    for (const direction of [1, -1]) {
      const samples = run(instance, Array.from({ length: 120 }, (_, index) => candle(200 + direction * index)))
      expect(value(samples[119]!, 'fisher')).toBeCloseTo(direction * 2 * Math.atanh(0.999), 9)
      expect(samples.every(sample => sample.values.every(item => Number.isFinite(item.value)))).toBe(true)
    }
  })

  it('挤压动量需要完整KC残差窗口，采用回归末端值并有三种挤压状态', () => {
    const instance: IndicatorInstance = { ...style, kind: 'squeeze', parameters: { period: 2, multiplier: 2, kcPeriod: 2, kcMultiplier: 1.5 } }
    const samples = run(instance, [1, 2, 4, 3].map(close => candle(close)))
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'momentum')).toBeUndefined()
    expect(value(samples[2]!, 'momentum')).toBe(1)
    expect(value(samples[3]!, 'momentum')).toBe(-0.5)
    const on = run(instance, [candle(10, { high: 20, low: 1 }), candle(11, { high: 21, low: 2 })])[1]!
    expect(on.values.find(item => item.key === 'squeeze-state')?.colorIndex).toBe(4)
    const off = run({ ...instance, parameters: { ...instance.parameters, kcMultiplier: 0.1 } }, [1, 3].map(close => candle(close)))[1]!
    expect(off.values.find(item => item.key === 'squeeze-state')?.colorIndex).toBe(5)
    const neutral = run(instance, [candle(10), candle(10)])[1]!
    expect(neutral.values.find(item => item.key === 'squeeze-state')?.colorIndex).toBe(6)
    const one = run({ ...instance, parameters: { period: 1, multiplier: 2, kcPeriod: 1, kcMultiplier: 1 } }, [candle(3)])[0]!
    expect(value(one, 'momentum')).toBe(0)
  })

  it('长BB窗口不会阻塞短KC残差预热，各输出按自身窗口发布', () => {
    const instance: IndicatorInstance = { ...style, kind: 'squeeze', parameters: { period: 5, multiplier: 2, kcPeriod: 2, kcMultiplier: 1.5 } }
    const samples = run(instance, [1, 2, 4, 3, 5].map(close => candle(close)))
    expect(value(samples[2]!, 'momentum')).toBe(1)
    expect(value(samples[2]!, 'squeeze-state')).toBeUndefined()
    expect(value(samples[4]!, 'squeeze-state')).toBe(0)
  })

  it('三样本挤压动量取真实回归末端，不能退化为最后一个残差', () => {
    const instance: IndicatorInstance = { ...style, kind: 'squeeze', parameters: { period: 3, multiplier: 2, kcPeriod: 3, kcMultiplier: 1.5 } }
    const samples = run(instance, [1, 2, 4, 3, 5].map(close => candle(close)))
    // 三个独立残差为19/12、0、1；均值31/36、斜率-7/24，末端为41/72。
    expect(value(samples[3]!, 'momentum')).toBeUndefined()
    expect(value(samples[4]!, 'momentum')).toBeCloseTo(41 / 72, 12)
  })

  it('WaveTrend逐级完整EMA设种，零偏差时CI取零', () => {
    const instance: IndicatorInstance = { ...style, kind: 'wavetrend', parameters: { channel: 2, average: 2, signal: 2 } }
    const samples = run(instance, [1, 3, 2, 4, 3].map(close => candle(close)))
    expect(samples[2]!.values).toEqual([])
    expect(value(samples[3]!, 'wt1')).toBeCloseTo(400 / 11, 12)
    expect(value(samples[3]!, 'wt2')).toBeUndefined()
    expect(value(samples[4]!, 'wt1')).toBeCloseTo(-560 / 99, 12)
    expect(value(samples[4]!, 'wt2')).toBeCloseTo(1520 / 99, 12)
    expect(value(samples[4]!, 'histogram')).toBeCloseTo(-2080 / 99, 12)
    expect(run(instance, Array.from({ length: 8 }, () => candle(2)))[7]!.values.map(item => item.value)).toEqual([0, 0, 0])
  })

  it('SMI Ergodic无乘100，双EMA和信号分别完整设种', () => {
    const instance: IndicatorInstance = { ...style, kind: 'smi-ergodic', parameters: { fast: 2, slow: 2, signal: 2 } }
    const samples = run(instance, [1, 3, 2, 6, 3].map(close => candle(close)))
    expect(samples[2]!.values).toEqual([])
    expect(value(samples[3]!, 'smi')).toBeCloseTo(5 / 7, 12)
    expect(value(samples[3]!, 'signal')).toBeUndefined()
    expect(value(samples[4]!, 'smi')).toBeCloseTo(-1 / 19, 12)
    expect(value(samples[4]!, 'signal')).toBeCloseTo(44 / 133, 12)
    expect(value(samples[4]!, 'histogram')).toBeCloseTo(-51 / 133, 12)
    expect(run(instance, Array.from({ length: 8 }, () => candle(2)))[7]!.values.map(item => item.value)).toEqual([0, 0, 0])
  })

  it('QQE从RSI逐级预热，跟踪前柱带的单向穿越并输出原始0到100尺度', () => {
    const instance: IndicatorInstance = { ...style, kind: 'qqe', parameters: { period: 1, smoothing: 1, multiplier: 0.5 } }
    const samples = run(instance, [1, 2, 3, 2, 1, 2].map(close => candle(close)))
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'rsi')).toBe(100)
    expect(value(samples[1]!, 'qqe')).toBeUndefined()
    expect(samples.slice(2).map(sample => value(sample, 'qqe'))).toEqual([100, 50, 0, 50])
    expect(samples.slice(2).map(sample => sample.direction)).toEqual(['up', 'down', 'down', 'up'])
    expect(run(instance, [candle(2), candle(2), candle(2)])[2]!.values.map(item => item.value)).toEqual([50, 50])
  })

  it('VFI用前N柱量均值和30项对数收益波动，完整flow窗口后输出', () => {
    const instance: IndicatorInstance = { ...style, kind: 'vfi', parameters: { period: 3, coefficient: 0.2, volumeMultiplier: 2.5, signal: 2 } }
    const candles = Array.from({ length: 36 }, (_, index) => candle(index % 2 === 0 ? 1 : 2))
    const samples = run(instance, candles)
    expect(samples[31]!.values).toEqual([])
    expect(value(samples[32]!, 'vfi')).toBe(-1)
    expect(value(samples[32]!, 'signal')).toBeUndefined()
    expect(value(samples[33]!, 'vfi')).toBe(1)
    expect(value(samples[33]!, 'signal')).toBe(0)
    expect(value(samples[33]!, 'histogram')).toBe(1)
    const clipped = run({ ...instance, parameters: { ...instance.parameters, volumeMultiplier: 0.5 } }, candles)
    expect(value(clipped[32]!, 'vfi')).toBe(-0.5)
    const quiet = run({ ...instance, parameters: { ...instance.parameters, coefficient: 20 } }, candles)
    expect(value(quiet[35]!, 'vfi')).toBe(0)
    const zero = run(instance, Array.from({ length: 36 }, () => candle(2, { volume: { value: 0, kind: 'base-asset', unit: 'BTC' } })))
    expect(zero[35]!.values.map(item => item.value)).toEqual([0, 0, 0])
  })

  it('VFI价格为零时留白并清除对数收益链，恢复后重新完整预热', () => {
    const instance: IndicatorInstance = { ...style, kind: 'vfi', parameters: { period: 3, coefficient: 0.2, volumeMultiplier: 2.5, signal: 2 } }
    const candles = Array.from({ length: 80 }, (_, index) => candle(index % 2 === 0 ? 1 : 2))
    candles[40] = candle(0)
    const samples = run(instance, candles)
    expect(samples[39]!.values).not.toEqual([])
    expect(samples[40]!.values).toEqual([])
    expect(samples[41]!.values).toEqual([])
    expect(samples[40]!.state.windows.volume).toHaveLength(3)
    expect(samples[40]!.state.windows.returns).toBeUndefined()
    expect(samples[40]!.state.windows.flows).toBeUndefined()
    expect(samples[40]!.state.windows.signal).toBeUndefined()
    expect(samples[40]!.state.values.signal).toBeUndefined()
    expect(samples[72]!.values).toEqual([])
    expect(value(samples[73]!, 'vfi')).toBe(1)
    expect(value(samples[73]!, 'signal')).toBeUndefined()
    expect(value(samples[74]!, 'signal')).toBe(0)
    expect(Object.values(samples[79]!.state.windows).every(window => window?.every(Number.isFinite))).toBe(true)
  })

  it('VFI当前放量按前柱平均量裁剪并归一，当前量不能进入自己的基准', () => {
    const instance: IndicatorInstance = { ...style, kind: 'vfi', parameters: { period: 1, coefficient: 0.2, volumeMultiplier: 2.5, signal: 1 } }
    const candles = Array.from({ length: 33 }, (_, index) => candle(index % 2 === 0 ? 1 : 2))
    candles[30] = candle(1, { volume: { value: 100, kind: 'base-asset', unit: 'BTC' } })
    const samples = run(instance, candles)
    expect(value(samples[30]!, 'vfi')).toBe(-2.5)
    expect(value(samples[31]!, 'vfi')).toBe(0.1)
    expect(value(samples[32]!, 'vfi')).toBe(-1)
  })

  it('Vix Fix分别预热柱、波动上轨和最高值比例阈值，使用总体标准差', () => {
    const instance: IndicatorInstance = { ...style, kind: 'vix-fix', parameters: { period: 2, bandPeriod: 2, multiplier: 2, rangePeriod: 2, percentile: 0.85 } }
    const samples = run(instance, [candle(10), candle(12), candle(11, { low: 9 }), candle(12)])
    expect(samples[0]!.values).toEqual([])
    expect(value(samples[1]!, 'vix')).toBe(0)
    expect(value(samples[1]!, 'upper')).toBeUndefined()
    expect(value(samples[2]!, 'vix')).toBe(25)
    expect(value(samples[2]!, 'upper')).toBe(37.5)
    expect(value(samples[2]!, 'high')).toBe(21.25)
    expect(samples[2]!.values.find(item => item.key === 'vix')?.colorIndex).toBe(1)
    expect(samples[3]!.values.find(item => item.key === 'vix')?.colorIndex).toBe(0)
  })

  it('Vix Fix零分母保持中性有限值，各阈值按各自完整窗口输出', () => {
    const instance: IndicatorInstance = { ...style, kind: 'vix-fix', parameters: { period: 1, bandPeriod: 3, multiplier: 2, rangePeriod: 1, percentile: 0.85 } }
    const samples = run(instance, [candle(0), candle(2), candle(3)])
    expect(value(samples[0]!, 'vix')).toBe(0)
    expect(value(samples[0]!, 'upper')).toBeUndefined()
    expect(value(samples[0]!, 'high')).toBe(0)
    expect(samples[2]!.values.every(item => Number.isFinite(item.value))).toBe(true)
    expect(value(samples[2]!, 'upper')).toBe(0)
  })

  it('重算未确认柱不污染确认状态，恢复检查点与整段重放一致', () => {
    const instances: IndicatorInstance[] = [
      { ...style, kind: 'fisher', parameters: { period: 2 } },
      { ...style, kind: 'squeeze', parameters: { period: 3, multiplier: 2, kcPeriod: 3, kcMultiplier: 1.5 } },
      { ...style, kind: 'wavetrend', parameters: { channel: 2, average: 3, signal: 2 } },
      { ...style, kind: 'smi-ergodic', parameters: { fast: 2, slow: 3, signal: 2 } },
      { ...style, kind: 'qqe', parameters: { period: 2, smoothing: 2, multiplier: 1 } },
      { ...style, kind: 'vfi', parameters: { period: 3, coefficient: 0.2, volumeMultiplier: 2.5, signal: 2 } },
      { ...style, kind: 'vix-fix', parameters: { period: 3, bandPeriod: 2, multiplier: 2, rangePeriod: 4, percentile: 0.85 } },
    ]
    const candles = Array.from({ length: 180 }, (_, index) => candle(30 + Math.sin(index * 0.7) * 10 + index * 0.1))
    for (const instance of instances) {
      const samples = run(instance, candles)
      const checkpoint = samples[100]!.state
      stepAdvanced(instance, candle(60), candles[100]!, checkpoint)
      expect(stepAdvanced(instance, candles[101]!, candles[100]!, checkpoint)).toEqual(samples[101])
      expect(Object.values(samples[179]!.state.windows).every(window => window !== undefined && window.length <= 30)).toBe(true)
      expect(samples.every(sample => sample.values.every(item => Number.isFinite(item.value)))).toBe(true)
    }
  })

  it('非本模块指标返回null交给其他计算模块', () => {
    expect(stepAdvanced({ ...style, kind: 'volume', parameters: {} }, candle(2), null, empty())).toBeNull()
  })
})
