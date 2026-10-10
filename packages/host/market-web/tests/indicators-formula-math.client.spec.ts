/** 分组公式共用的窗口、平滑种子和真实波幅。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { append, copyState, mean, publish, smooth, trueRange } from '../src/indicators/formula-math.ts'
import type { FormulaState, FormulaValue } from '../src/indicators/runtime-types.ts'

const empty: FormulaState = { windows: {}, values: {}, counts: {} }
function candle(close: number, high: number, low: number): MarketCandle {
  return { openTime: 0, closeTime: 59_999, open: close, close, high, low,
    volume: { value: 1, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }
}

describe('共享公式数学', () => {
  it('复制稀疏记录，后续窗口和值更新不修改旧快照', () => {
    const original: FormulaState = Object.freeze({ windows: Object.freeze({ close: Object.freeze([1, 2]) }),
      values: Object.freeze({ ema: 1.5 }), counts: Object.freeze({ stage: 2 }) })
    const next = copyState(original)
    expect(next).toEqual(original)
    expect(next.windows).not.toBe(original.windows)
    expect(next.values).not.toBe(original.values)
    expect(next.counts).not.toBe(original.counts)
    expect(append(next, 'close', 3, 2)).toEqual([2, 3])
    next.values.ema = 2.5
    next.counts.stage = 3
    expect(original).toEqual({ windows: { close: [1, 2] }, values: { ema: 1.5 }, counts: { stage: 2 } })
  })

  it('已有只读区域保持引用，空窗口从第一根建立并限制长度', () => {
    const regions = Object.freeze([{ from: 0, to: 1, lower: 1, upper: 2,
      direction: 'up' as const, confirmedAt: 1, status: 'open' as const }])
    expect(copyState({ ...empty, regions }).regions).toBe(regions)
    const state = copyState(empty)
    expect(append(state, 'close', 8, 2)).toEqual([8])
    expect(append(state, 'close', 4, 2)).toEqual([8, 4])
    expect(append(state, 'close', 6, 2)).toEqual([4, 6])
    expect(mean(state.windows.close ?? [])).toBe(5)
    expect(mean([0, 0])).toBe(0)
  })

  it('支撑阻力价格带复用不可变快照，不在复制时丢失强度时刻', () => {
    const zones = Object.freeze([{ id: 'support:0', from: 0, to: 60_000, lower: 1, upper: 2,
      kind: 'support' as const, confirmedAt: 60_000, strength: 1, updatedAt: 60_000,
      status: 'active' as const, colorIndex: 0 }])
    expect(copyState({ ...empty, zones }).zones).toBe(zones)
  })

  it('EMA先取完整周期均值种子，之后按指定权重递推', () => {
    const state = copyState(empty)
    expect(smooth(state, 'ema', 1, 3, 0.5)).toEqual({ ready: false, value: 1 })
    expect(smooth(state, 'ema', 2, 3, 0.5)).toEqual({ ready: false, value: 1.5 })
    expect(smooth(state, 'ema', 3, 3, 0.5)).toEqual({ ready: true, value: 2 })
    expect(smooth(state, 'ema', 8, 3, 0.5)).toEqual({ ready: true, value: 5 })
    expect(state.windows.ema).toEqual([1, 2, 3])
  })

  it('零种子有效；同一接口可按Wilder权重递推且周期一立即有效', () => {
    const state = copyState(empty)
    expect(smooth(state, 'wilder', 0, 2, 0.5)).toEqual({ ready: false, value: 0 })
    expect(smooth(state, 'wilder', 0, 2, 0.5)).toEqual({ ready: true, value: 0 })
    expect(smooth(state, 'wilder', 6, 2, 0.5)).toEqual({ ready: true, value: 3 })
    expect(smooth(state, 'one', 7, 1, 1)).toEqual({ ready: true, value: 7 })
    expect(smooth(state, 'one', 2, 1, 1)).toEqual({ ready: true, value: 2 })
  })

  it('只发布已预热样本，零值保留', () => {
    const values: FormulaValue[] = []
    publish(values, 'ema1', { ready: false, value: 2 })
    publish(values, 'ema1', { ready: true, value: 0 })
    expect(values).toEqual([{ key: 'ema1', value: 0 }])
  })

  it('首根真实波幅取高低差，后续同时考虑前收跳空', () => {
    expect(trueRange(candle(3, 5, 1), null)).toBe(4)
    expect(trueRange(candle(11, 12, 10), candle(3, 5, 1))).toBe(9)
    expect(trueRange(candle(3, 5, 1), candle(11, 12, 10))).toBe(10)
    expect(trueRange(candle(3, 5, 1), candle(3, 4, 2))).toBe(4)
  })
})
