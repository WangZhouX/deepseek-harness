/** 完整目录默认参数经持久化和真实公式得到同轴、有限、可知的结果。 */
import { describe, expect, it } from 'vitest'
import type {
  MarketAggregateTrade, MarketCandle, MarketCandles, MarketDepthSnapshot, MarketOptionContract,
} from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import type { IndicatorFrame } from '../src/indicators/types.ts'
import { createIndicatorInstance, indicatorDefinitions } from '../src/web/indicator-catalog.ts'
import { defaultIndicatorPreferences, validateIndicatorPreferences } from '../src/web/indicator-preferences.ts'

const hour = 3_600_000
const day = 24 * hour
const start = Date.UTC(2023, 0, 1)
function candle(openTime: number, duration: number, index: number): MarketCandle {
  const close = 100 + index / 50 + Math.sin(index / 8) * 4
  const volume = 10 + index % 7
  const buy = volume * (index % 3 === 0 ? 0.3 : 0.6)
  return { openTime, closeTime: openTime + duration - 1, open: close - 0.5, high: close + 2, low: close - 2, close,
    volume: { value: volume, kind: 'base-asset', unit: 'BTC' },
    quoteVolume: { value: close * volume, kind: 'quote-asset', unit: 'USDT' }, baseVolume: null,
    takerBuyVolume: { value: buy, kind: 'base-asset', unit: 'BTC' },
    takerBuyQuoteVolume: { value: close * buy, kind: 'quote-asset', unit: 'USDT' } }
}
function input(): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT',
    pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  const candles = Array.from({ length: 1500 }, (_, index) => candle(start + (300 * 24 - 1500 + index) * hour, hour, index))
  const now = start + 300 * day - hour / 2
  const trades: MarketAggregateTrade[] = []
  for (let index = candles.length - 9; index < candles.length - 1; index++) {
    const current = candles[index]!
    const quantity = current.volume.value / 4
    const prices = [current.open, current.high, current.low, current.close]
    const times = [current.openTime, current.openTime + hour / 4, current.openTime + hour / 2, current.closeTime]
    for (const [position, price] of prices.entries()) {
      trades.push({ id: (trades.length + 1) as MarketAggregateTrade['id'], price, quantity, time: times[position]!, buyerMaker: position % 2 === 1 })
    }
    candles[index] = { ...current,
      quoteVolume: { value: prices.reduce((total, price) => total + price * quantity, 0), kind: 'quote-asset', unit: 'USDT' },
      takerBuyVolume: { value: quantity * 2, kind: 'base-asset', unit: 'BTC' },
      takerBuyQuoteVolume: { value: (current.open + current.low) * quantity, kind: 'quote-asset', unit: 'USDT' } }
  }
  const sources = (['1h', '4h', '1d'] as const).map((interval, index) => {
    const duration = [hour, 4 * hour, day][index]!
    const count = [1501, 501, 301][index]!
    return { interval, generation: 1, status: 'ready' as const, error: null,
      candles: Array.from({ length: count }, (_, position) =>
        candle(start + 300 * day + (position - count + 1) * duration, duration, position)).filter(current => current.openTime <= now) }
  })
  const market: MarketCandles = { product: 'usdm', symbol: 'BTCUSDT', interval: '1h', contract, candles: candles.slice(1000), updatedAt: now,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: now, error: null } }
  const last = candles.at(-1)!
  const lastClosed = candles.at(-2)!
  const snapshots: readonly MarketDepthSnapshot[] = [0, 1].map(index => ({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
    observedAt: now - 5000 + index * 5000, exchangeTime: now - 5000 + index * 5000, updateId: (index + 1) as MarketDepthSnapshot['updateId'],
    bids: [{ price: last.close - 0.5, quantity: 2000 + index * 100 }, { price: last.close - 1, quantity: 4000 }],
    asks: [{ price: last.close + 0.5, quantity: 1800 }, { price: last.close + 1, quantity: 3500 + index * 100 }] }))
  const strike = Math.round(last.close)
  const expiryDate = start + 307 * day
  const contracts: readonly MarketOptionContract[] = [-5, 0, 5].flatMap((offset, index) => (['CALL', 'PUT'] as const).map(side => ({
    symbol: `BTC-231104-${strike + offset}-${side === 'CALL' ? 'C' : 'P'}` as MarketOptionContract['symbol'], strike: strike + offset,
    side, expiryDate, unit: 1, openInterest: (index + 1) * (side === 'CALL' ? 10 : 15),
  })))
  const peerContract: MarketCandles['contract'] = { ...contract, id: 'usdm:ETHUSDT' as MarketCandles['contract']['id'],
    symbol: 'ETHUSDT', pair: 'ETHUSDT', baseAsset: 'ETH' }
  const peer: MarketCandles = { ...market, symbol: 'ETHUSDT', contract: peerContract,
    candles: candles.map(current => ({ ...current, open: current.open / 2, high: current.high / 2,
      low: current.low / 2, close: current.close / 2,
      volume: { ...current.volume, unit: 'ETH' },
      quoteVolume: current.quoteVolume === null ? null : { ...current.quoteVolume, value: current.quoteVolume.value / 2 },
      takerBuyVolume: current.takerBuyVolume === undefined || current.takerBuyVolume === null
        ? null : { ...current.takerBuyVolume, unit: 'ETH' },
      takerBuyQuoteVolume: current.takerBuyQuoteVolume === undefined || current.takerBuyQuoteVolume === null
        ? null : { ...current.takerBuyQuoteVolume, value: current.takerBuyQuoteVolume.value / 2 } })) }
  return { market,
    history: candles.slice(0, 1000), historyStatus: 'ready', historyError: null, sources, now, generation: 1,
    supplemental: {
      trades: { status: 'ready', generation: 1, error: null, data: { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', trades,
        requestedFrom: candles.at(-9)!.openTime, requestedTo: lastClosed.closeTime, coveredFrom: candles.at(-9)!.openTime,
        coveredTo: lastClosed.closeTime, complete: true, limited: false } },
      depth: { status: 'ready', generation: 1, error: null, data: { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
        sampleIntervalMs: 5000, startedAt: snapshots[0]!.observedAt, snapshots, updatedAt: snapshots.at(-1)!.observedAt } },
      spot: { status: 'ready', generation: 1, error: null, data: {
        symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', candles: market.candles, updatedAt: now,
      } },
      options: { status: 'ready', generation: 1, error: null, data: {
        underlying: 'BTC', quoteAsset: 'USDT', expiryDate, contracts, observedAt: last.openTime,
      } },
      reference: { status: 'ready', generation: 1, error: null, data: peer },
    } }
}

describe('完整目录与真实引擎集成', () => {
  it('75项可用默认实例完成预热，逐笔、盘口、现货、期权、参照市场及UTC锚均贯通', () => {
    const definitions = indicatorDefinitions.filter(item => item.kind !== null)
    expect(definitions).toHaveLength(75)
    const instances = definitions.flatMap(item => item.kind === null ? [] : [createIndicatorInstance(item.kind)])
    const preferences = { ...defaultIndicatorPreferences(), indicators: instances }
    expect(validateIndicatorPreferences(JSON.parse(JSON.stringify(preferences)))).toEqual(preferences)
    const frame = input()
    const axis = new Set(frame.market.candles.map(item => item.openTime))
    const fullAxis = new Set([...frame.history, ...frame.market.candles].map(item => item.openTime))
    const engine = createIndicatorEngine({ maxCandles: 10_000, warmupCandles: 1000, maxRegions: 80,
      analytics: { maxTrades: 2000, maxTradePages: 16, maxTradeWindowMs: 12 * hour, maxCells: 10_000 } })
    const results = engine.calculate(frame, instances)
    expect(results).toHaveLength(75)
    for (const [index, result] of results.entries()) {
      const definition = definitions[index]!
      const instance = instances[index]!
      expect(result.kind, definition.name).toBe(instance.kind)
      expect(result.status, definition.name).toBe('ready')
      expect(result.reason, definition.name).toBeNull()
      expect(result.placement, definition.name).toBe(definition.placement)
      for (const series of result.series) {
        expect(series.colorIndex).toBeLessThan(instance.colors.length)
        const times = series.points.map(point => point.openTime)
        expect(times).toEqual([...new Set(times)].sort((left, right) => left - right))
        for (const point of series.points) {
          expect(axis.has(point.openTime), definition.name).toBe(true)
          expect(Number.isFinite(point.value), definition.name).toBe(true)
          if (point.colorIndex !== undefined) expect(point.colorIndex).toBeLessThan(instance.colors.length)
        }
      }
      expect(result.markers?.length ?? 0).toBeLessThanOrEqual(80)
      for (const marker of result.markers ?? []) {
        expect(axis.has(marker.openTime)).toBe(true)
        expect(marker.confirmedAt).toBeLessThanOrEqual(frame.now)
        expect(Number.isFinite(marker.value)).toBe(true)
        expect(marker.colorIndex).toBeLessThan(instance.colors.length)
      }
      for (const segment of result.segments ?? []) {
        expect(fullAxis.has(segment.from)).toBe(true)
        expect(fullAxis.has(segment.to)).toBe(true)
        expect(segment.confirmedAt).toBeLessThanOrEqual(frame.now)
        expect([segment.fromValue, segment.toValue].every(Number.isFinite)).toBe(true)
        expect(segment.colorIndex).toBeLessThan(instance.colors.length)
      }
      for (const zone of result.zones ?? []) {
        expect(zone.updatedAt).toBeLessThanOrEqual(frame.now)
        expect([zone.lower, zone.upper, zone.strength].every(Number.isFinite)).toBe(true)
        expect(zone.colorIndex).toBeLessThan(instance.colors.length)
      }
      for (const row of result.structure ?? []) {
        expect(row.status).toBe('ready')
        expect(row.points).toHaveLength(frame.market.candles.length)
        for (const point of row.points) {
          expect(axis.has(point.openTime)).toBe(true)
          expect(point.confirmedAt).toBeLessThanOrEqual(point.openTime)
        }
      }
      if (result.heatmap !== undefined) {
        expect(result.heatmap.cells.length, definition.name).toBeGreaterThan(0)
        expect(result.heatmap.cells.length).toBeLessThanOrEqual(10_000)
        expect(result.heatmap.cells.some(cell => cell.value !== 0 || cell.buy !== 0 || cell.sell !== 0)).toBe(true)
        for (const cell of result.heatmap.cells) {
          expect([cell.from, cell.to, cell.lower, cell.upper, cell.buy, cell.sell, cell.value].every(Number.isFinite)).toBe(true)
          expect(cell.confirmedAt).toBeLessThanOrEqual(frame.now)
          expect(cell.colorIndex).toBeLessThan(instance.colors.length)
        }
      }
      if (result.profile !== undefined) {
        expect(result.profile.levels.length, definition.name).toBeGreaterThan(0)
        expect(result.profile.observedAt).toBeLessThanOrEqual(frame.now)
        expect(result.profile.levels.some(level => level.value !== 0 || level.buy !== 0 || level.sell !== 0)).toBe(true)
        for (const level of result.profile.levels) {
          expect([level.lower, level.upper, level.buy, level.sell, level.value].every(Number.isFinite)).toBe(true)
          expect(level.colorIndex).toBeLessThan(instance.colors.length)
        }
      }
      for (const summary of result.summaries ?? []) {
        expect(Number.isFinite(summary.value)).toBe(true)
        expect(summary.observedAt).toBeLessThanOrEqual(frame.now)
      }
    }
    expect(results.find(result => result.kind === 'futures-net-inflow')?.series[0]?.points.map(point => Math.sign(point.value)))
      .toEqual(expect.arrayContaining([-1, 1]))
    expect(results.find(result => result.kind === 'cvd-divergence')?.unit).toBe('BTC')
    expect(results.find(result => result.kind === 'opening-range')?.series[0]?.points.length).toBeGreaterThan(0)
    expect(results.find(result => result.kind === 'spot-net-inflow')?.series[0]?.points.some(point => point.value !== 0)).toBe(true)
    expect(results.find(result => result.kind === 'max-pain')?.series[0]?.points.length).toBeGreaterThan(0)
    engine.dispose()
  })
})
