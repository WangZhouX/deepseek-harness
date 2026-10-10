/** 新特色公式的确认事件、有限检查点和独立来源生命周期。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import type { IndicatorFrame, IndicatorInstance } from '../src/indicators/types.ts'

const minute = 60_000
const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const config = { maxCandles: 50, warmupCandles: 20, maxRegions: 3 }
const ut: IndicatorInstance = { ...style, kind: 'ut-bot', parameters: { period: 2, multiplier: 1 } }
function candle(index: number, close: number): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: close, close, high: close + 1, low: close - 1,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }
}
function frame(candles: readonly MarketCandle[], fields: Partial<IndicatorFrame> = {}): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT',
    pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract, candles, updatedAt: 1,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null } },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: 100_000_000, generation: 1, ...fields }
}

describe('特色指标引擎整合', () => {
  it('价格线可暂定，买卖事件必须收盘；同柱修订从前状态重算且不残留旧事件', () => {
    const all = [10, 12, 15, 10].map((close, index) => candle(index, close))
    const engine = createIndicatorEngine(config)
    const provisional = engine.calculate(frame(all, { now: 4 * minute - 1 }), [ut])[0]
    expect(provisional?.status).toBe('ready')
    expect(provisional?.series[0]?.points.at(-1)?.value).toBe(14.625)
    expect(provisional?.markers ?? []).toEqual([])
    const confirmed = engine.calculate(frame(all, { now: 4 * minute }), [ut])[0]
    expect(confirmed?.markers).toEqual([{ id: 'ut-bot:180000:sell', openTime: 3 * minute, value: 11,
      confirmedAt: 4 * minute, labelKey: 'sell', direction: 'down', colorIndex: 2 }])
    const revised = engine.calculate(frame([...all.slice(0, -1), candle(3, 15)], { now: 4 * minute }), [ut])[0]
    expect(revised?.markers ?? []).toEqual([])
  })

  it('趋势价格和事件在长期滚动、回退检查点、换参数、换代次及释放后保持生命周期', () => {
    const all = Array.from({ length: 32 }, (_, index) => candle(index, 10 + Math.sin(index) * 8))
    const engine = createIndicatorEngine({ ...config, maxCandles: 4 })
    for (let end = 4; end <= all.length; end++) {
      const input = frame(all.slice(end - 4, end))
      const actual = engine.calculate(input, [ut])[0]
      const reference = createIndicatorEngine(config).calculate({ ...input, history: all.slice(0, end - 4) }, [ut])[0]
      expect(actual?.series).toEqual(reference?.series)
      expect(actual?.markers ?? []).toEqual(reference?.markers ?? [])
    }
    const input = frame(all.slice(-5, -1))
    const retreated = engine.calculate(input, [ut])[0]
    const reference = createIndicatorEngine(config).calculate({ ...input, history: all.slice(0, -5) }, [ut])[0]
    expect(retreated?.series).toEqual(reference?.series)
    expect(retreated?.markers ?? []).toEqual(reference?.markers ?? [])
    const changed: IndicatorInstance = { ...ut, parameters: { period: 3, multiplier: 2 } }
    expect(engine.calculate(input, [changed])[0]).toEqual(createIndicatorEngine(config).calculate(input, [changed])[0])
    expect(engine.calculate({ ...input, generation: 2 }, [ut])[0]).toEqual(createIndicatorEngine(config).calculate(input, [ut])[0])
    engine.calculate(input, [])
    expect(engine.calculate(input, [ut])[0]).toEqual(createIndicatorEngine(config).calculate(input, [ut])[0])
    engine.dispose()
    engine.dispose()
    expect(engine.calculate(input, [ut])).toEqual([])
  })

  it('新趋势真实断档后重新预热，完整种子不触发跨断档买卖事件', () => {
    const first = [10, 12, 15].map((close, index) => candle(index, close))
    const afterGap = [1, 10, 12].map((close, index) => candle(index + 10, close))
    const result = createIndicatorEngine(config).calculate(frame([...first, ...afterGap]), [ut])[0]
    const reference = createIndicatorEngine(config).calculate(frame(afterGap), [ut])[0]
    expect(result?.series[0]?.points.filter(point => point.openTime >= 10 * minute)).toEqual(reference?.series[0]?.points)
    expect(result?.markers ?? []).toEqual(reference?.markers ?? [])
    expect(createIndicatorEngine(config).calculate(frame([...first, afterGap[0]!]), [ut])[0]?.status).toBe('warming')
  })

  it('已检查足够柱但没有支撑阻力事件时正常就绪，空轴仍为预热状态', () => {
    const sr: IndicatorInstance = { ...style, kind: 'support-resistance', parameters: { left: 1, right: 1, atrPeriod: 2, multiplier: 0.5 } }
    const engine = createIndicatorEngine(config)
    const result = engine.calculate(frame(Array.from({ length: 8 }, (_, index) => candle(index, 10))), [sr])[0]
    expect(result).toMatchObject({ status: 'ready', reason: null, series: [] })
    expect(result?.markers ?? []).toEqual([])
    expect(result?.zones ?? []).toEqual([])
    expect(engine.calculate(frame([]), [sr])[0]?.status).toBe('warming')
  })

  it('全帧基础和真实前期来源通过独立入口，不能落入逐根公式空结果', () => {
    const patterns: IndicatorInstance = { ...style, kind: 'patterns', parameters: {
      left: 1, right: 1, tolerance: 0.5, lookback: 20, dojiRatio: 0.1, shadowRatio: 2,
    } }
    const key: IndicatorInstance = { ...style, kind: 'key-levels', parameters: { period: '1d' } }
    const result = createIndicatorEngine(config).calculate(frame([candle(0, 10), candle(1, 10), candle(2, 10)]), [patterns, key])
    expect(result[0]?.kind).toBe('patterns')
    expect(result[1]).toMatchObject({ kind: 'key-levels', status: 'loading', reason: 'source-pending' })
  })

  it('多周期稀疏结构事件裁剪后仍延续最后已知状态，各来源分别保留确认时刻', () => {
    const multi: IndicatorInstance = { ...style, kind: 'multi-timeframe-structure', parameters: {
      period1: '3m', period2: '5m', period3: '15m', left: 1, right: 1,
    } }
    const closes = [10, 15, 8, 16, 9, 17, 10, 18, ...Array.from({ length: 16 }, (_, index) => index + 19)]
    const engine = createIndicatorEngine({ ...config, maxCandles: 4 })
    for (let end = 8; end <= closes.length; end++) {
      const sources = (['3m', '5m', '15m'] as const).map((interval, index) => {
        const duration = [3, 5, 15][index]! * minute
        const candles = closes.slice(0, end).map((close, position) => ({ ...candle(position, close),
          openTime: position * duration, closeTime: (position + 1) * duration - 1 }))
        return { interval, status: 'ready' as const, error: null, candles: end === 8 ? candles : candles.slice(-4) }
      })
      const input = frame([candle(end * 15 + 1, 30), candle(end * 15 + 2, 30)], { sources })
      const result = engine.calculate(input, [multi])[0]
      expect(result?.status).toBe('ready')
      expect(result?.structure?.map(row => row.points.map(point => point.trend))).toEqual([['up', 'up'], ['up', 'up'], ['up', 'up']])
      expect(result?.structure?.map(row => row.points[0]?.confirmedAt)).toEqual([18 * minute, 30 * minute, 90 * minute])
    }
  })

  it('结构线段和价格带在滚动后回退时与完整历史一致，不泄露后来端点和强度', () => {
    const structures: readonly IndicatorInstance[] = [
      { ...style, kind: 'support-resistance', parameters: { left: 1, right: 1, atrPeriod: 1, multiplier: 0.1 } },
      { ...style, kind: 'trendline-breakout', parameters: { left: 1, right: 1 } },
    ]
    const all = [8, 10, 7, 9, 7, 8, 9, 10, 8, 6, 9, 7, 10, 8, 11, 9].map((close, index) => candle(index, close))
    const engine = createIndicatorEngine({ ...config, maxCandles: 4 })
    for (let end = 4; end <= all.length; end++) {
      const input = frame(all.slice(end - 4, end))
      const actual = engine.calculate(input, structures)
      const reference = createIndicatorEngine(config).calculate({ ...input, history: all.slice(0, end - 4) }, structures)
      expect(actual).toEqual(reference)
    }
    const input = frame(all.slice(-5, -1))
    const reference = createIndicatorEngine(config).calculate({ ...input, history: all.slice(0, -5) }, structures)
    expect(engine.calculate(input, structures)).toEqual(reference)
  })
})
