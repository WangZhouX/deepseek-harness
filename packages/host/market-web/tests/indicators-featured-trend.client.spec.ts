/** 公开趋势公式的独立数值、初始化、确认事件与检查点回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepFeaturedTrend } from '../src/indicators/featured-trend.ts'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance, IndicatorSeriesKey } from '../src/indicators/types.ts'

const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const empty = (): FormulaState => ({ windows: {}, values: {}, counts: {} })
function candle(close: number, index: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * 60_000, closeTime: (index + 1) * 60_000 - 1, open: close, high: close + 1, low: close - 1, close,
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
    const sample = stepFeaturedTrend(instance, current, previous, state)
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

describe('公开特色趋势公式', () => {
  it('UT Bot完整Wilder ATR后建立真实价格种子，四分支追踪只产生交叉事件', () => {
    const instance: IndicatorInstance = { ...style, kind: 'ut-bot', parameters: { period: 2, multiplier: 1 } }
    const candles = [10, 12, 15, 10, 8, 16].map((close, index) => candle(close, index))
    const samples = run(instance, candles)
    expect(samples[0]!.values).toEqual([])
    expect(samples.slice(1).map(sample => value(sample, 'ut-stop'))).toEqual([9.5, 11.75, 14.625, 11.8125, 9.59375])
    expect(samples[1]!.markers ?? []).toEqual([])
    expect(samples[2]!.markers ?? []).toEqual([])
    expect(samples[3]!.markers).toEqual([{ id: 'ut-bot:180000:sell', openTime: 180_000, value: 11,
      confirmedAt: 240_000, labelKey: 'sell', direction: 'down', colorIndex: 2 }])
    expect(samples[4]!.markers ?? []).toEqual([])
    expect(samples[5]!.markers).toEqual([{ id: 'ut-bot:300000:buy', openTime: 300_000, value: 15,
      confirmedAt: 360_000, labelKey: 'buy', direction: 'up', colorIndex: 1 }])
    expect(samples.slice(1).map(sample => sample.direction)).toEqual(['up', 'up', 'down', 'down', 'up'])
  })

  it('UT Bot平贴零波动不产生信号，脱离贴合后按双序列交叉判断', () => {
    const instance: IndicatorInstance = { ...style, kind: 'ut-bot', parameters: { period: 1, multiplier: 1 } }
    const candles = [10, 10, 11, 10].map((close, index) => candle(close, index, { high: close, low: close }))
    const samples = run(instance, candles)
    expect(samples[0]!.markers ?? []).toEqual([])
    expect(samples[1]!.markers ?? []).toEqual([])
    expect(samples[2]!.markers?.[0]?.labelKey).toBe('buy')
    expect(samples[3]!.markers?.[0]?.labelKey).toBe('sell')
    expect(samples.every(sample => sample.values.every(item => Number.isFinite(item.value)))).toBe(true)
  })

  it('AlphaTrend以完整RSI和SMA真实波幅设种，延迟两柱并去重交叉事件', () => {
    const instance: IndicatorInstance = { ...style, kind: 'alphatrend', parameters: { period: 2, multiplier: 1, momentum: 'rsi' } }
    const samples = run(instance, [10, 12, 14, 13, 10, 8, 9, 13, 16, 6, 4, 3].map((close, index) => candle(close, index)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'alpha')).toBe(10)
    expect(value(samples[2]!, 'alpha-delayed')).toBeUndefined()
    expect(value(samples[4]!, 'alpha-delayed')).toBe(10)
    expect(value(samples[8]!, 'alpha')).toBe(10.5)
    expect(samples[8]!.markers?.[0]).toMatchObject({ id: 'alphatrend:480000:buy', labelKey: 'buy', value: 10.5,
      confirmedAt: 540_000, direction: 'up', colorIndex: 2 })
    expect(samples[9]!.markers ?? []).toEqual([])
    expect(value(samples[11]!, 'alpha')).toBe(6.5)
    expect(samples[11]!.markers?.[0]).toMatchObject({ labelKey: 'sell', colorIndex: 3, direction: 'down', value: 6.5 })
  })

  it('AlphaTrend MFI使用自身市场原单位，真实零成交量不自动切换RSI', () => {
    const instance: IndicatorInstance = { ...style, kind: 'alphatrend', parameters: { period: 1, multiplier: 1, momentum: 'mfi' } }
    const closes = [10, 12, 10, 3, 2, 8, 14]
    const base = run(instance, closes.map((close, index) => candle(close, index)))
    const contracts = run(instance, closes.map((close, index) => candle(close, index,
      { volume: { value: 10, kind: 'contracts', unit: '张' } })))
    expect(contracts).toEqual(base)
    expect(value(base[1]!, 'alpha')).toBe(8)
    expect(base[4]!.markers?.[0]?.labelKey).toBe('sell')
    expect(base[6]!.markers?.[0]?.labelKey).toBe('buy')
    const zero = run(instance, Array.from({ length: 5 }, (_, index) => candle(10, index,
      { volume: { value: 0, kind: 'contracts', unit: '张' } })))
    expect(value(zero[1]!, 'alpha')).toBe(13)
    expect(zero[4]!.direction).toBe('down')
    expect(zero.every(sample => (sample.markers ?? []).length === 0)).toBe(true)
  })

  it('AlphaTrend平贴后再次同向交叉不重复标买，等待相反方向事件', () => {
    const instance: IndicatorInstance = { ...style, kind: 'alphatrend', parameters: { period: 1, multiplier: 1, momentum: 'rsi' } }
    const samples = run(instance, [10, 11, 12, 12, 12, 13, 14, 14, 14, 15, 16].map((close, index) =>
      candle(close, index, { high: close, low: close })))
    expect(samples.flatMap(sample => sample.markers ?? []).map(item => [item.openTime, item.labelKey])).toEqual([[360_000, 'buy']])
    expect(value(samples[10]!, 'alpha')).toBe(15)
    expect(value(samples[10]!, 'alpha-delayed')).toBe(14)
    expect(samples[10]!.markers ?? []).toEqual([])
  })

  it('HalfTrend从首柱价格建立状态，趋势转换承接另一侧追踪线', () => {
    const instance: IndicatorInstance = { ...style, kind: 'halftrend', parameters: { amplitude: 1, atrPeriod: 1, channelDeviation: 2 } }
    const samples = run(instance, [10, 13, 14, 9, 7, 15].map((close, index) => candle(close, index)))
    expect(samples.map(sample => value(sample, 'halftrend'))).toEqual([9, 12, 13, 13, 8, 8])
    expect(value(samples[3]!, 'upper')).toBe(19)
    expect(value(samples[3]!, 'lower')).toBe(7)
    expect(samples[3]!.markers?.[0]).toMatchObject({ labelKey: 'sell', value: 19, colorIndex: 4,
      openTime: 180_000, confirmedAt: 240_000, direction: 'down' })
    expect(samples[5]!.markers?.[0]).toMatchObject({ labelKey: 'buy', value: -1, colorIndex: 3, direction: 'up' })
  })

  it('HalfTrend在ATR预热期间继续推进趋势状态，不在首输出柱补发历史翻转', () => {
    const instance: IndicatorInstance = { ...style, kind: 'halftrend', parameters: { amplitude: 1, atrPeriod: 4, channelDeviation: 2 } }
    const samples = run(instance, [10, 13, 14, 9, 7, 15].map((close, index) => candle(close, index)))
    expect(samples.slice(0, 3).every(sample => sample.values.length === 0)).toBe(true)
    expect(value(samples[3]!, 'halftrend')).toBe(13)
    expect(samples[3]!.direction).toBe('down')
    expect(samples[3]!.markers ?? []).toEqual([])
    expect(samples[5]!.markers?.[0]?.labelKey).toBe('buy')
    const longAmplitude = run({ ...instance, parameters: { amplitude: 4, atrPeriod: 1, channelDeviation: 2 } },
      [10, 13, 14, 9, 7, 15].map((close, index) => candle(close, index)))
    expect(longAmplitude.slice(0, 3).every(sample => sample.values.length === 0)).toBe(true)
    expect(longAmplitude[3]!.values).toHaveLength(3)
  })

  it('枢轴超级趋势只在右侧确认柱建立加权中心，以前带决定转向', () => {
    const instance: IndicatorInstance = { ...style, kind: 'pivot-supertrend', parameters: { pivotPeriod: 1, atrPeriod: 1, multiplier: 1 } }
    const samples = run(instance, [10, 14, 11, 7, 10, 15, 11, 6, 9, 16].map((close, index) => candle(close, index)))
    expect(samples[1]!.values).toEqual([])
    expect(value(samples[2]!, 'center')).toBe(15)
    expect(value(samples[2]!, 'pivot-supertrend')).toBe(11)
    expect(samples[2]!.markers ?? []).toEqual([])
    expect(value(samples[4]!, 'center')).toBe(12)
    expect(value(samples[6]!, 'center')).toBeCloseTo(40 / 3, 12)
    expect(value(samples[8]!, 'center')).toBeCloseTo(95 / 9, 12)
    expect(samples[3]!.markers?.[0]).toMatchObject({ labelKey: 'sell', value: 19, colorIndex: 3,
      openTime: 180_000, confirmedAt: 240_000, direction: 'down' })
    expect(samples[9]!.markers?.[0]).toMatchObject({ labelKey: 'buy', colorIndex: 2, direction: 'up' })
    expect(value(samples[9]!, 'pivot-supertrend')).toBeCloseTo(59 / 9, 12)
  })

  it('枢轴超级趋势平顶不被认作严格枢轴，同柱高低枢轴优先高点', () => {
    const instance: IndicatorInstance = { ...style, kind: 'pivot-supertrend', parameters: { pivotPeriod: 1, atrPeriod: 1, multiplier: 1 } }
    const plateau = run(instance, [10, 14, 14, 10].map((close, index) => candle(close, index)))
    expect(plateau.every(sample => sample.values.length === 0)).toBe(true)
    const outside = run(instance, [candle(10, 0), candle(10, 1, { high: 15, low: 5 }), candle(10, 2, { high: 12, low: 8 })])
    expect(value(outside[2]!, 'center')).toBe(15)
  })

  it('四项长序列窗口有界、当前柱重算不污染检查点，重置后重新完整预热', () => {
    const instances: IndicatorInstance[] = [
      { ...style, kind: 'ut-bot', parameters: { period: 3, multiplier: 1 } },
      { ...style, kind: 'alphatrend', parameters: { period: 3, multiplier: 1, momentum: 'rsi' } },
      { ...style, kind: 'halftrend', parameters: { amplitude: 3, atrPeriod: 5, channelDeviation: 2 } },
      { ...style, kind: 'pivot-supertrend', parameters: { pivotPeriod: 2, atrPeriod: 3, multiplier: 1 } },
    ]
    const candles = Array.from({ length: 180 }, (_, index) => candle(30 + Math.sin(index * 0.7) * 10 + index * 0.1, index))
    for (const instance of instances) {
      const samples = run(instance, candles)
      const checkpoint = samples[100]!.state
      stepFeaturedTrend(instance, candle(60, 101), candles[100]!, checkpoint)
      expect(stepFeaturedTrend(instance, candles[101]!, candles[100]!, checkpoint)).toEqual(samples[101])
      expect(Object.values(samples[179]!.state.windows).every(window => window !== undefined && window.length <= 5)).toBe(true)
      expect(samples.every(sample => sample.values.every(item => Number.isFinite(item.value)))).toBe(true)
      const afterGap = stepFeaturedTrend(instance, candle(20, 1000), null, empty())!
      expect(afterGap.values).toEqual([])
      expect(afterGap.markers ?? []).toEqual([])
      const ids = samples.flatMap(sample => sample.markers ?? []).map(marker => marker.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(samples.flatMap(sample => sample.markers ?? []).every(marker => marker.confirmedAt === marker.openTime + 60_000)).toBe(true)
    }
  })

  it('其他指标交由其他公式模块处理', () => {
    expect(stepFeaturedTrend({ ...style, kind: 'volume', parameters: {} }, candle(2, 0), null, empty())).toBeNull()
  })
})
