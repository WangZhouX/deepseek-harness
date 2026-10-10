/** UTC日累计与三柱缺口的独立数值和形成时刻。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { stepAnchored } from '../src/indicators/anchored.ts'
import type { FormulaState } from '../src/indicators/runtime-types.ts'
import type { IndicatorInstance } from '../src/indicators/types.ts'

const minute = 60_000
const empty: FormulaState = { windows: {}, values: {}, counts: {} }
const style = { visible: true, colors: [], lineWidth: 1 as const }
const vwap: IndicatorInstance = { ...style, kind: 'vwap', parameters: {} }
const fvg: IndicatorInstance = { ...style, kind: 'fvg', parameters: {} }
function candle(index: number, low: number, high: number, volume = 2, quote = 20): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, low, high, open: low, close: high,
    volume: { value: volume, kind: 'base-asset', unit: 'BTC' }, quoteVolume: { value: quote, kind: 'quote-asset', unit: 'USDT' }, baseVolume: null }
}
function run(candles: readonly MarketCandle[], kind = vwap, now = 1_000_000_000, maxRegions = 3) {
  let state = empty
  return candles.map((current, index) => {
    const sample = stepAnchored(kind, current, candles[index - 1] ?? null, state, now, maxRegions)!
    state = sample.state
    return sample
  })
}

describe('日锚点与FVG', () => {
  it('VWAP累计真实成交额和量，零成交量留白，跨UTC日重新累计', () => {
    const samples = run([candle(0, 1, 2, 0, 0), candle(1, 3, 4, 2, 40), candle(2, 3, 5, 3, 90), candle(1440, 6, 8, 2, 14)])
    expect(samples.map(sample => sample.values)).toEqual([[], [{ key: 'vwap', value: 20 }], [{ key: 'vwap', value: 26 }], [{ key: 'vwap', value: 7 }]])
    expect(empty).toEqual({ windows: {}, values: {}, counts: {} })
  })

  it('没有日锚点、缺中间柱或缺成交额时不发布累计价', () => {
    expect(run([candle(1, 1, 2), candle(2, 2, 3)]).map(sample => sample.values)).toEqual([[], []])
    expect(run([candle(0, 1, 2), candle(2, 2, 3)])[1]?.values).toEqual([])
    expect(run([{ ...candle(0, 1, 2), quoteVolume: null }])[0]?.values).toEqual([])
  })

  it('FVG在第三根收盘时形成；第三根自身不回填，第四根触及后第五根回填', () => {
    const candles = [candle(0, 1, 2), candle(1, 2, 4), candle(2, 4, 5)]
    expect(run(candles, fvg, 3 * minute - 1).at(-1)?.state.regions).toEqual([])
    const formed = run(candles, fvg, 3 * minute).at(-1)?.state.regions
    expect(formed).toEqual([{ from: 2 * minute, to: 3 * minute, lower: 2, upper: 4, direction: 'up', confirmedAt: 3 * minute, status: 'open' }])
    const touched = run([...candles, candle(3, 3, 5)], fvg).at(-1)?.state.regions
    expect(touched?.[0]).toMatchObject({ status: 'touched', to: 4 * minute })
    const filled = run([...candles, candle(3, 3, 5), candle(4, 1, 5), candle(5, 3, 5)], fvg).at(-1)?.state.regions
    expect(filled?.[0]).toMatchObject({ status: 'filled', to: 5 * minute })
  })

  it('看跌区间反向触及回填，限制保留区域数量', () => {
    const down = [candle(0, 6, 8), candle(1, 4, 6), candle(2, 1, 3), candle(3, 2, 5), candle(4, 2, 7)]
    expect(run(down, fvg).at(-1)?.state.regions?.[0]).toMatchObject({ direction: 'down', lower: 3, upper: 6, status: 'filled' })
    expect(run(down.slice(0, 4), fvg).at(-1)?.state.regions?.[0]).toMatchObject({ status: 'touched' })
    const rising = Array.from({ length: 10 }, (_, index) => candle(index, index * 3, index * 3 + 1))
    expect(run(rising, fvg, 1_000_000_000, 2).at(-1)?.state.regions).toHaveLength(2)
    expect(run([candle(0, 1, 5), candle(1, 1, 5), candle(2, 1, 5)], fvg).at(-1)?.state.regions).toEqual([])
    expect(run([candle(0, 1, 2), candle(1, 2, 3), candle(4, 8, 9)], fvg).at(-1)?.state.regions).toEqual([])
    expect(stepAnchored({ ...style, kind: 'volume', parameters: {} }, candle(0, 1, 2), null, empty, 1_000_000, 3)).toBeNull()
  })
})
