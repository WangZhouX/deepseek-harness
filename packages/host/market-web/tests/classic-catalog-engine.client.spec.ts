/** 目录默认实例通过真实计算引擎产生可绘制结果，防止只有入口没有实现。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import type { IndicatorFrame } from '../src/indicators/types.ts'
import { createIndicatorInstance, indicatorDefinitions } from '../src/web/indicator-catalog.ts'
import { defaultIndicatorPreferences, validateIndicatorPreferences } from '../src/web/indicator-preferences.ts'

const hour = 3_600_000
const day = 24 * hour
const start = Date.UTC(2023, 0, 1)

function candle(openTime: number, duration: number, index: number): MarketCandle {
  const close = 100 + index / 50 + Math.sin(index / 8) * 4
  return { openTime, closeTime: openTime + duration - 1, open: close - 0.5, high: close + 2, low: close - 2, close,
    volume: { value: 10 + index % 7, kind: 'base-asset', unit: 'BTC' },
    quoteVolume: { value: close * (10 + index % 7), kind: 'quote-asset', unit: 'USDT' }, baseVolume: null }
}

function input(): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'],
    product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
    contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  const candles = Array.from({ length: 1500 }, (_, index) => candle(start + (300 * 24 - 1500 + index) * hour, hour, index))
  const sources = Array.from({ length: 301 }, (_, index) => candle(start + index * day, day, index))
  return { market: { contract, candles: candles.slice(1000), interval: '1h', product: 'usdm', symbol: 'BTCUSDT',
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null }, updatedAt: 1 },
  history: candles.slice(0, 1000), historyStatus: 'ready', historyError: null,
  sources: [{ interval: '1d', candles: sources, status: 'ready', error: null, generation: 1 }],
  now: start + 300 * day, generation: 1 }
}

describe('经典目录与真实引擎集成', () => {
  it('42个可用经典默认实例都能持久化、完成预热并产生同轴有限数值', () => {
    const definitions = indicatorDefinitions.filter(item => item.category === 'classic' && item.kind !== null)
    expect(definitions).toHaveLength(42)
    const instances = definitions.flatMap(item => item.kind === null ? [] : [createIndicatorInstance(item.kind)])
    const preferences = { ...defaultIndicatorPreferences(), indicators: instances }
    expect(validateIndicatorPreferences(JSON.parse(JSON.stringify(preferences)))).toEqual(preferences)
    const frame = input()
    const engine = createIndicatorEngine({ maxCandles: 10_000, warmupCandles: 1000, maxRegions: 80 })
    const results = engine.calculate(frame, instances)
    expect(results).toHaveLength(42)
    const axis = new Set(frame.market.candles.map(item => item.openTime))
    for (const [index, result] of results.entries()) {
      const definition = definitions[index]!
      const instance = instances[index]!
      expect(result.kind, definition.name).toBe(instance.kind)
      expect(result.status, definition.name).toBe('ready')
      expect(result.placement, definition.name).toBe(definition.placement)
      expect(result.series.some(series => series.points.length > 0), definition.name).toBe(true)
      for (const series of result.series) {
        expect(series.colorIndex, `${definition.name}/${series.key}`).toBeLessThan(instance.colors.length)
        for (const point of series.points) {
          expect(Number.isFinite(point.value), definition.name).toBe(true)
          expect(axis.has(point.openTime), definition.name).toBe(true)
          if (point.colorIndex !== undefined) expect(point.colorIndex, definition.name).toBeLessThan(instance.colors.length)
        }
      }
    }
    engine.dispose()
  })
})
