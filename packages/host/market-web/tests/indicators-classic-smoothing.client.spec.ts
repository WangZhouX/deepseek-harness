/** 均线与价格通道的数值、逐级预热和不可变有界状态回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepSmoothing } from '../src/indicators/classic-smoothing.ts'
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
    const sample = stepSmoothing(instance, current, previous, state)!
    expect(sample).not.toBeNull()
    expect(state).toEqual(before)
    expect(sample.state).not.toBe(state)
    expect(sample.values.every(item => Number.isFinite(item.value))).toBe(true)
    state = sample.state
    previous = current
    return sample
  })
}
function value(sample: FormulaSample, key: IndicatorSeriesKey): number | undefined {
  return sample.values.find(item => item.key === key)?.value
}

describe('逐根经典均线与通道', () => {
  it('BBI需要四条简单均线全部完成预热，再取其等权均值', () => {
    const samples = run({ ...style, kind: 'bbi', parameters: { period1: 1, period2: 2, period3: 3, period4: 4 } },
      [1, 2, 3, 4, 5].map(close => candle(close)))
    expect(samples[2]!.values).toEqual([])
    expect(value(samples[3]!, 'bbi')).toBe(3.25)
    expect(value(samples[4]!, 'bbi')).toBe(4.25)
    expect(Object.values(samples[4]!.state.windows).every(window => window !== undefined && window.length <= 4)).toBe(true)
  })

  it('SMA逐根更新完整周期窗口，平价和单周期均值有效', () => {
    const samples = run({ ...style, kind: 'sma', parameters: { period: 3 } }, [1, 3, 2, 9].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'sma')).toBe(2)
    expect(value(samples[3]!, 'sma')).toBeCloseTo(14 / 3, 12)
    expect(value(run({ ...style, kind: 'sma', parameters: { period: 1 } }, [candle(0)])[0]!, 'sma')).toBe(0)
  })

  it('HMA按新近数据的递增加权均值计算，根号阶段只接收有效中间值', () => {
    const samples = run({ ...style, kind: 'hma', parameters: { period: 4 } }, [1, 2, 3, 4, 5, 6].map(close => candle(close)))
    expect(samples[3]!.values).toEqual([])
    expect(value(samples[4]!, 'hma')).toBeCloseTo(5, 12)
    expect(value(samples[5]!, 'hma')).toBeCloseTo(6, 12)
    const odd = run({ ...style, kind: 'hma', parameters: { period: 3 } }, [1, 2, 3, 4].map(close => candle(close)))
    expect(value(odd[3]!, 'hma')).toBeCloseTo(13 / 3, 12)
    expect(value(run({ ...style, kind: 'hma', parameters: { period: 1 } }, [candle(7)])[0]!, 'hma')).toBe(7)
  })

  it('GMMA十二条EMA独立以完整周期均值设种，后续保留递推状态', () => {
    const samples = run({ ...style, kind: 'gmma', parameters: {} }, Array.from({ length: 61 }, (_, index) => candle(index + 1)))
    expect(samples[1]!.values).toEqual([])
    expect(samples[2]!.values).toEqual([{ key: 'gmma1', value: 2 }])
    expect(value(samples[3]!, 'gmma1')).toBe(3)
    expect(samples[58]!.values).toHaveLength(11)
    expect(samples[59]!.values.map(item => item.key)).toEqual(Array.from({ length: 12 }, (_, index) => `gmma${index + 1}`))
    expect(value(samples[59]!, 'gmma12')).toBe(30.5)
    expect(value(samples[60]!, 'gmma12')).toBe(31.5)
    expect(Object.values(samples[60]!.state.windows).every(window => window !== undefined && window.length <= 60)).toBe(true)
  })

  it('TMA的双重SMA在偶数与奇数周期都恰好等待N根，未预热值不会进入第二阶段', () => {
    const even = run({ ...style, kind: 'tma', parameters: { period: 4 } }, [1, 2, 3, 4, 5].map(close => candle(close)))
    expect(even[2]!.values).toEqual([])
    expect(value(even[3]!, 'tma')).toBe(2.5)
    expect(value(even[4]!, 'tma')).toBe(3.5)
    const odd = run({ ...style, kind: 'tma', parameters: { period: 5 } }, [1, 2, 3, 4, 5].map(close => candle(close)))
    expect(odd[3]!.values).toEqual([])
    expect(value(odd[4]!, 'tma')).toBe(3)
    expect(value(run({ ...style, kind: 'tma', parameters: { period: 1 } }, [candle(7)])[0]!, 'tma')).toBe(7)
  })

  it('ATR通道使用SMA中线和Wilder真实波幅，Keltner中线使用EMA', () => {
    const candles = [candle(1, { high: 3, low: 0 }), candle(4, { high: 5, low: 3 }), candle(2, { high: 3, low: 1 })]
    const parameters = { period: 2, atrPeriod: 2, multiplier: 2 }
    const atr = run({ ...style, kind: 'atr-channel', parameters }, candles)
    expect(atr[0]!.values).toEqual([])
    expect(atr[1]!.values).toEqual([{ key: 'upper', value: 9.5 }, { key: 'middle', value: 2.5 }, { key: 'lower', value: -4.5 }])
    expect(atr[2]!.values).toEqual([{ key: 'upper', value: 9.5 }, { key: 'middle', value: 3 }, { key: 'lower', value: -3.5 }])
    const keltner = run({ ...style, kind: 'keltner', parameters }, candles)
    expect(keltner[0]!.values).toEqual([])
    expect(value(keltner[2]!, 'middle')).toBeCloseTo(13 / 6, 12)
    expect(value(keltner[2]!, 'upper')).toBeCloseTo(26 / 3, 12)
    expect(value(keltner[2]!, 'lower')).toBeCloseTo(-13 / 3, 12)
  })

  it('ATR及Keltner两个周期独立预热，零波幅上下轨重合', () => {
    for (const kind of ['atr-channel', 'keltner'] as const) {
      for (const parameters of [{ period: 1, atrPeriod: 3, multiplier: 2 }, { period: 3, atrPeriod: 1, multiplier: 2 }]) {
        const samples = run({ ...style, kind, parameters }, [candle(4), candle(4), candle(4)])
        expect(samples[1]!.values).toEqual([])
        expect(samples[2]!.values.map(item => item.value)).toEqual([4, 4, 4])
      }
    }
  })

  it('唐奇安通道按高低价滚动取极值，旧极值离窗后更新中线', () => {
    const samples = run({ ...style, kind: 'donchian', parameters: { period: 2 } },
      [candle(5, { high: 10, low: 0 }), candle(5, { high: 7, low: 2 }), candle(5, { high: 6, low: 4 })])
    expect(samples[0]!.values).toEqual([])
    expect(samples[1]!.values).toEqual([{ key: 'upper', value: 10 }, { key: 'middle', value: 5 }, { key: 'lower', value: 0 }])
    expect(samples[2]!.values).toEqual([{ key: 'upper', value: 7 }, { key: 'middle', value: 4.5 }, { key: 'lower', value: 2 }])
  })

  it('线性回归通道取回归线末端，宽度使用对拟合线的残差而非收盘价标准差', () => {
    const samples = run({ ...style, kind: 'linreg-channel', parameters: { period: 3, multiplier: 2 } }, [1, 3, 2, 6].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'middle')).toBe(2.5)
    expect(value(samples[2]!, 'upper')).toBeCloseTo(2.5 + Math.SQRT2, 12)
    expect(value(samples[2]!, 'lower')).toBeCloseTo(2.5 - Math.SQRT2, 12)
    expect(value(samples[3]!, 'middle')).toBeCloseTo(31 / 6, 12)
    const line = run({ ...style, kind: 'linreg-channel', parameters: { period: 3, multiplier: 2 } }, [1, 2, 3].map(close => candle(close)))[2]!
    expect(line.values.map(item => item.value)).toEqual([3, 3, 3])
    const single = run({ ...style, kind: 'linreg-channel', parameters: { period: 1, multiplier: 2 } }, [candle(9)])[0]!
    expect(single.values.map(item => item.value)).toEqual([9, 9, 9])
  })

  it('因果纳达拉亚沃森包络只看当前及过去，完整残差窗口后发布三轨', () => {
    const instance: IndicatorInstance = { ...style, kind: 'nw-envelope', parameters: { period: 2, bandwidth: 1, multiplier: 3 } }
    const samples = run(instance, [1, 2, 4, 8].map(close => candle(close)))
    expect(samples[1]!.values).toEqual([])
    const weight = Math.exp(-0.5)
    const middle = (4 + 2 * weight) / (1 + weight)
    const firstResidual = 2 - (2 + weight) / (1 + weight)
    const secondResidual = 4 - middle
    const width = 3 * (firstResidual + secondResidual) / 2
    expect(value(samples[2]!, 'middle')).toBeCloseTo(middle, 12)
    expect(value(samples[2]!, 'upper')).toBeCloseTo(middle + width, 12)
    expect(value(samples[2]!, 'lower')).toBeCloseTo(middle - width, 12)
    const replay = run(instance, [1, 2, 4, 100].map(close => candle(close)))
    expect(replay[2]).toEqual(samples[2])
    const flat = run(instance, [candle(3), candle(3), candle(3)])[2]!
    for (const item of flat.values) expect(item.value).toBeCloseTo(3, 12)
    expect(Object.values(samples[3]!.state.windows).every(window => window !== undefined && window.length <= 2)).toBe(true)
  })

  it('纳达拉亚沃森最小周期当根完成两级预热，极窄带宽仍有当前根的单位权重', () => {
    const single = run({ ...style, kind: 'nw-envelope', parameters: { period: 1, bandwidth: 0.1, multiplier: 3 } },
      [candle(7), candle(11)])
    expect(single[0]!.values.map(item => item.value)).toEqual([7, 7, 7])
    expect(single[1]!.values.map(item => item.value)).toEqual([11, 11, 11])
    const narrow = run({ ...style, kind: 'nw-envelope', parameters: { period: 2, bandwidth: 0.1, multiplier: 3 } },
      [candle(3), candle(5), candle(8)])
    expect(narrow[1]!.values).toEqual([])
    expect(narrow[2]!.values.map(item => item.value)).toEqual([8, 8, 8])
  })

  it('一目均衡表分阶段发布高低中值和未经时间投影的跨度，迟行原值取当根收盘', () => {
    const samples = run({ ...style, kind: 'ichimoku', parameters: { conversion: 2, base: 3, span: 4, displacement: 2 } },
      [candle(2, { high: 3, low: 1 }), candle(5, { high: 6, low: 3 }), candle(4, { high: 5, low: 2 }),
        candle(7, { high: 8, low: 6 }), candle(8, { high: 9, low: 7 })])
    expect(samples[0]!.values).toEqual([{ key: 'chikou', value: 2 }])
    expect(value(samples[1]!, 'tenkan')).toBe(3.5)
    expect(value(samples[1]!, 'kijun')).toBeUndefined()
    expect(value(samples[2]!, 'kijun')).toBe(3.5)
    expect(value(samples[2]!, 'senkouA')).toBe(3.75)
    expect(value(samples[2]!, 'senkouB')).toBeUndefined()
    expect(value(samples[3]!, 'senkouB')).toBe(4.5)
    expect(value(samples[4]!, 'senkouB')).toBe(5.5)
    expect(value(samples[4]!, 'chikou')).toBe(8)
    expect(Object.values(samples[4]!.state.windows).every(window => window !== undefined && window.length <= 4)).toBe(true)
  })

  it('只处理所属均线和通道指标，其他种类交还计算分派', () => {
    expect(stepSmoothing({ ...style, kind: 'volume', parameters: {} }, candle(1), null, empty())).toBeNull()
  })
})
