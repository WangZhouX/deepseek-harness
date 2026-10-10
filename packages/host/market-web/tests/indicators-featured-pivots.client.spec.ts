/** 严格分形保留原柱位置，且只在完整右侧闭合窗口后确认。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { discoverPivots, stepConfirmedPivots } from '../src/indicators/newfeatured-pivots.ts'
import type { FormulaState } from '../src/indicators/runtime-types.ts'

function candle(index: number, high: number, low: number): MarketCandle {
  return { openTime: index * 60_000, closeTime: index * 60_000 + 59_999, open: (high + low) / 2, close: (high + low) / 2, high, low,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }
}
const empty: FormulaState = { windows: {}, values: {}, counts: {} }

describe('已确认严格分形', () => {
  it('原柱严格高低均符合时同时确认，右确认延迟和位置分别保留', () => {
    const candles = [candle(0, 3, 2), candle(1, 5, 1), candle(2, 4, 2)]
    expect(discoverPivots(candles, 1, 1, 179_999)).toEqual([])
    expect(discoverPivots(candles, 1, 1, 180_000)).toEqual([
      { kind: 'high', openTime: 60_000, value: 5, index: 1, confirmationIndex: 2, confirmedAt: 180_000 },
      { kind: 'low', openTime: 60_000, value: 1, index: 1, confirmationIndex: 2, confirmedAt: 180_000 },
    ])
  })

  it('相等左右极值不算分形，历史不足不提前确认', () => {
    expect(discoverPivots([candle(0, 5, 1), candle(1, 5, 1), candle(2, 5, 1)], 1, 1, 180_000)).toEqual([])
    expect(discoverPivots([candle(0, 3, 2), candle(1, 5, 1)], 1, 1, 180_000)).toEqual([])
    expect(discoverPivots([], 3, 3, 180_000)).toEqual([])
    const first = stepConfirmedPivots(candle(1, 5, 1), candle(0, 3, 2), empty, 1, 1, 120_000)
    expect(first.state.counts['pivot-index']).toBe(0)
    expect(first.ready).toBe(false)
  })

  it('缺柱后重新积累窗口，指数从新连续段开始，不跨断档确认', () => {
    const candles = [candle(0, 3, 2), candle(1, 5, 1), candle(4, 4, 2), candle(5, 6, 1), candle(6, 4, 2)]
    expect(discoverPivots(candles, 1, 1, 420_000)).toEqual([
      { kind: 'high', openTime: 300_000, value: 6, index: 1, confirmationIndex: 2, confirmedAt: 420_000 },
      { kind: 'low', openTime: 300_000, value: 1, index: 1, confirmationIndex: 2, confirmedAt: 420_000 },
    ])
  })

  it('保留调用方其它快照，窗口有界且未闭合柱不推进状态', () => {
    let state: FormulaState = { windows: { other: [7] }, values: { other: 8 }, counts: { other: 9 } }
    let previous: MarketCandle | null = null
    for (let index = 0; index < 10; index++) {
      const current = candle(index, index + 3, index + 1)
      const before = structuredClone(state)
      Object.freeze(state)
      const sample = stepConfirmedPivots(current, previous, state, 2, 1, current.closeTime + 1)
      expect(state).toEqual(before)
      state = sample.state
      previous = current
      expect(sample.ready).toBe(index >= 3)
    }
    expect(state.windows['pivot-highs']).toHaveLength(4)
    expect(state.windows.other).toEqual([7])
    expect(state.values.other).toBe(8)
    expect(state.counts.other).toBe(9)
    const latest = candle(10, 15, 1)
    const tentative = stepConfirmedPivots(latest, previous, state, 2, 1, latest.closeTime)
    expect(tentative).toEqual({ state, pivots: [], ready: true })
    expect(tentative.state).toBe(state)
  })
})
