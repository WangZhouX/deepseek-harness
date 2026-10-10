/** 本地结构指标只在真实闭合确认柱发布事件，不将分形原坐标当作信号时刻。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepFeaturedStructure } from '../src/indicators/newfeatured-structure.ts'
import type { FormulaSample, FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance } from '../src/indicators/types.ts'

const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const empty: FormulaState = { windows: {}, values: {}, counts: {} }
function candle(index: number, close: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * 60_000, closeTime: index * 60_000 + 59_999, open: close, high: close + 1, low: close - 1, close,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null, ...fields }
}
function prices(closes: readonly number[]): MarketCandle[] { return closes.map((close, index) => candle(index, close)) }
function run(instance: IndicatorInstance, candles: readonly MarketCandle[], maximum = 80): FormulaSample[] {
  let state = empty
  let previous: MarketCandle | null = null
  return candles.map((current) => {
    const before = structuredClone(state)
    Object.freeze(state)
    Object.freeze(state.windows)
    Object.freeze(state.values)
    Object.freeze(state.counts)
    for (const window of Object.values(state.windows)) Object.freeze(window)
    const result = stepFeaturedStructure(instance, current, previous, state, current.closeTime + 1, maximum)
    expect(result).not.toBeNull()
    expect(state).toEqual(before)
    expect(result!.state).not.toBe(state)
    state = result!.state
    previous = current
    return result!
  })
}

describe('结构事件的共同生命周期', () => {
  it('未归属指标返回null，未收盘柱保持确认状态且不产生事件', () => {
    expect(stepFeaturedStructure({ ...style, kind: 'volume', parameters: {} }, candle(0, 5), null, empty, 60_000, 80)).toBeNull()
    const instance: IndicatorInstance = { ...style, kind: 'sweep-reversal', parameters: { left: 1, right: 1 } }
    const input = prices([5, 8, 5])
    const state = run(instance, input)[2]!.state
    const tentative = stepFeaturedStructure(instance, candle(3, 8, { high: 10 }), input[2]!, state, 239_999, 80)!
    expect(tentative.state).toBe(state)
    expect(tentative.markers).toEqual([])
    expect(tentative.ready).toBe(true)
    const cold = stepFeaturedStructure(instance, candle(0, 5), null, empty, 59_999, 80)!
    expect(cold.ready).toBe(false)
  })

  it('断档重置候选和比较锚，不跨缺失柱触发扫过或背离', () => {
    const instance: IndicatorInstance = { ...style, kind: 'sweep-reversal', parameters: { left: 1, right: 1 } }
    const input = prices([5, 8, 5])
    const state = run(instance, input)[2]!.state
    const afterGap = stepFeaturedStructure(instance, candle(8, 8, { high: 10 }), input[2]!, state, 540_000, 80)!
    expect(afterGap.markers).toEqual([])
    expect(afterGap.ready).toBe(false)
    expect(afterGap.state.counts['pivot-index']).toBe(0)
  })
})

describe('支撑阻力固定区域与已确认触碰强度', () => {
  const instance: IndicatorInstance = { ...style, kind: 'support-resistance', parameters: { left: 1, right: 1, atrPeriod: 1, multiplier: 0.1 } }
  it('固定首次ATR边界，邻近同类分形只增强度，突破使区域停止延伸', () => {
    const samples = run(instance, prices([5, 3, 5, 3.1, 5, 0, 5]))
    const first = samples[2]!.state.zones!.find(zone => zone.kind === 'support')!
    expect(first).toMatchObject({ from: 120_000, to: 180_000, lower: 1.7, upper: 2.3, confirmedAt: 180_000,
      strength: 1, updatedAt: 180_000, status: 'active', colorIndex: 0 })
    const stronger = samples[4]!.state.zones!.find(zone => zone.id === first.id)!
    expect(stronger).toMatchObject({ lower: 1.7, upper: 2.3, strength: 2, updatedAt: 300_000 })
    expect(samples[4]!.markers).toHaveLength(1)
    expect(samples[4]!.markers![0]).toMatchObject({ openTime: 240_000, confirmedAt: 300_000, labelKey: 'support' })
    expect(samples[5]!.state.zones!.find(zone => zone.id === first.id)).toMatchObject({ status: 'invalidated', to: 360_000, updatedAt: 360_000 })
    expect(samples[6]!.state.zones!.find(zone => zone.id === first.id)?.to).toBe(360_000)
  })

  it('不混合同向远端或反向区域，区域个数受配置限制', () => {
    const samples = run(instance, prices([10, 8, 10, 4, 10, 2, 10]), 2)
    expect(samples[6]!.state.zones).toHaveLength(2)
    expect(samples[6]!.state.zones!.map(zone => zone.kind)).toEqual(['support', 'support'])
    expect(samples[6]!.state.zones![0]!.lower).not.toBe(samples[6]!.state.zones![1]!.lower)
    const resistance = run(instance, prices([5, 8, 5, 12]))[3]!.state.zones![0]!
    expect(resistance.kind).toBe('resistance')
    expect(resistance.status).toBe('invalidated')
  })

  it('完整窗口且ATR就绪但没有严格分形属于可用无信号，ATR未完成仍预热', () => {
    const flat = run(instance, prices([5, 5, 5]))[2]!
    expect(flat.ready).toBe(true)
    expect(flat.state.zones).toEqual([])
    const warming = run({ ...instance, parameters: { ...instance.parameters, atrPeriod: 5 } }, prices([5, 3, 5]))[2]!
    expect(warming.ready).toBe(false)
    expect(warming.state.zones).toEqual([])
  })

  it('多个固定区域重叠时按最近中心合并，不把较远匹配放到同一强度', () => {
    const input = [candle(0, 5), candle(1, 3), candle(2, 5), candle(3, 4.1),
      candle(4, 5, { high: 10, low: 4 }), candle(5, 3.9), candle(6, 5), candle(7, 3.1), candle(8, 5)]
    const samples = run({ ...instance, parameters: { ...instance.parameters, multiplier: 1 / 3 } }, input)
    const supports = samples[8]!.state.zones!.filter(zone => zone.kind === 'support')
    expect(supports).toHaveLength(2)
    expect(supports.map(zone => zone.strength)).toEqual([2, 2])
    expect((supports[0]!.upper + supports[0]!.lower) / 2).toBe(2)
    expect((supports[1]!.upper + supports[1]!.lower) / 2).toBeCloseTo(3.1, 12)
  })
})

describe('价格与RSI常规背离', () => {
  const instance: IndicatorInstance = { ...style, kind: 'indicator-divergence', parameters: { left: 1, right: 1, period: 2, minSeparation: 2, maxSeparation: 20 } }
  it('底背离只有独立两点价格段，信号位于第二低点的右确认柱', () => {
    const samples = run(instance, prices([10, 8, 9, 7, 8, 6, 8]))
    expect(samples[5]!.markers).toEqual([])
    expect(samples[6]!.markers).toEqual([expect.objectContaining({ openTime: 360_000, confirmedAt: 420_000,
      labelKey: 'bullish-divergence', direction: 'up', colorIndex: 0 })])
    expect(samples[6]!.segments).toEqual([expect.objectContaining({ from: 180_000, to: 300_000, fromValue: 6, toValue: 5,
      confirmedAt: 420_000, labelKey: 'bullish-divergence', direction: 'up' })])
    expect(samples.flatMap(sample => sample.segments ?? [])).toHaveLength(1)
  })

  it('顶背离使用高点原柱RSI，等价或越界间隔不误报', () => {
    const input = prices([10, 12, 11, 13, 12, 14, 12])
    const bearish = run(instance, input)[6]!
    expect(bearish.markers![0]).toMatchObject({ labelKey: 'bearish-divergence', direction: 'down', colorIndex: 1 })
    expect(bearish.segments![0]).toMatchObject({ fromValue: 14, toValue: 15 })
    const tooClose = { ...instance, parameters: { ...instance.parameters, minSeparation: 3 } }
    const tooFar = { ...instance, parameters: { ...instance.parameters, minSeparation: 1, maxSeparation: 1 } }
    expect(run(tooClose, input).flatMap(sample => sample.markers ?? [])).toEqual([])
    expect(run(tooFar, input).flatMap(sample => sample.markers ?? [])).toEqual([])
    expect(run(instance, prices([10, 12, 11, 13, 12, 13, 12])).flatMap(sample => sample.markers ?? [])).toEqual([])
  })

  it('平盘、单边和无RSI种子的分形均保留真实预热边界', () => {
    for (const input of [[10, 10, 10, 10], [10, 11, 12, 13], [13, 12, 11, 10]]) {
      const samples = run(instance, prices(input))
      expect(samples[0]!.ready).toBe(false)
      expect(samples[3]!.ready).toBe(true)
      expect(samples.flatMap(sample => sample.markers ?? [])).toEqual([])
    }
    expect(run({ ...instance, parameters: { ...instance.parameters, period: 10 } }, prices([10, 8, 9, 7, 8]))[4]!.ready).toBe(false)
  })
})

describe('有限趋势线与形成后的收盘突破', () => {
  const instance: IndicatorInstance = { ...style, kind: 'trendline-breakout', parameters: { left: 1, right: 1 } }
  it('下降阻力有限延伸，到实际收盘上穿时冻结并只触发一次', () => {
    const samples = run(instance, prices([8, 10, 7, 9, 7, 8, 9, 10]))
    const formed = samples[4]!.segments!.find(segment => segment.labelKey === 'trend-resistance')!
    expect(formed).toMatchObject({ from: 60_000, to: 240_000, fromValue: 11, toValue: 9.5, confirmedAt: 300_000, colorIndex: 1 })
    expect(samples[4]!.markers).toEqual([])
    expect(samples[6]!.markers).toEqual([expect.objectContaining({ openTime: 360_000, confirmedAt: 420_000,
      labelKey: 'breakout-up', colorIndex: 2 })])
    expect(samples[6]!.segments!.find(segment => segment.id === formed.id)?.toValue).toBe(8.5)
    expect(samples[7]!.markers).toEqual([])
    expect(samples[7]!.segments!.some(segment => segment.id === formed.id)).toBe(false)
  })

  it('上升支撑形成后收盘下穿，不能回补形成前穿越', () => {
    const samples = run(instance, prices([12, 10, 13, 11, 13, 12, 11]))
    expect(samples[6]!.markers![0]).toMatchObject({ labelKey: 'breakout-down', colorIndex: 3 })
    const input = prices([8, 10, 7, 9, 9.7, 10, 11])
    input[4] = candle(4, 9.7, { high: 9.8, low: 8.7 })
    expect(run(instance, input).flatMap(sample => sample.markers ?? [])).toEqual([])
  })
})

describe('局部道氏摆动结构', () => {
  const instance: IndicatorInstance = { ...style, kind: 'dow', parameters: { left: 1, right: 1 } }
  it('两高两低确认后分类，共同抬升为上涨、冲突为中性、共同下降为下跌', () => {
    const samples = run(instance, prices([10, 13, 11, 15, 12, 16, 11, 14, 10, 13]))
    expect(samples[4]!.ready).toBe(false)
    expect(samples[5]!.ready).toBe(true)
    expect(samples[5]!.markers![0]).toMatchObject({ openTime: 300_000, labelKey: 'dow-up', colorIndex: 2 })
    expect(samples[5]!.values).toEqual([{ key: 'high', value: 16 }, { key: 'low', value: 11 }])
    expect(samples[7]!.markers![0]).toMatchObject({ labelKey: 'dow-neutral', direction: 'neutral', colorIndex: 4 })
    expect(samples[8]!.markers![0]).toMatchObject({ labelKey: 'dow-down', direction: 'down', colorIndex: 3 })
    expect(samples[9]!.markers).toEqual([])
  })
})

describe('价格扫过分形后当柱收回', () => {
  const instance: IndicatorInstance = { ...style, kind: 'sweep-reversal', parameters: { left: 1, right: 1 } }
  const input = [candle(0, 5), candle(1, 8), candle(2, 5), candle(3, 8.5, { high: 10, low: 6 }),
    candle(4, 8.7, { high: 10, low: 6 }), candle(5, 9, { high: 11, low: 7 }), candle(6, 8, { high: 10, low: 6 }),
    candle(7, 10, { high: 12, low: 7 })]
  it('高点扫过收回只消费一次，新确认高点恢复新信号资格', () => {
    const samples = run(instance, input)
    expect(samples[3]!.markers![0]).toMatchObject({ openTime: 180_000, confirmedAt: 240_000, labelKey: 'sweep-down', colorIndex: 1 })
    expect(samples[4]!.markers).toEqual([])
    expect(samples[7]!.markers![0]).toMatchObject({ labelKey: 'sweep-down', confirmedAt: 480_000 })
  })

  it('低点逻辑对称，严格触及不算扫过，收盘未收回不发信号', () => {
    const mirrored = input.map(current => ({ ...current, open: 20 - current.open, close: 20 - current.close,
      high: 20 - current.low, low: 20 - current.high }))
    expect(run(instance, mirrored)[3]!.markers![0]).toMatchObject({ labelKey: 'sweep-up', direction: 'up', colorIndex: 0 })
    const touched = [...input.slice(0, 3), candle(3, 8, { high: 9, low: 6 }), candle(4, 10, { high: 11, low: 7 })]
    expect(run(instance, touched).flatMap(sample => sample.markers ?? [])).toEqual([])
  })
})
