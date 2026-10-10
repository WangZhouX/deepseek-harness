/** 免费补充来源的计算入口不依赖旧递推种子，缺资源和缺来源保留真实状态。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import type { IndicatorFrame, IndicatorInstance } from '../src/indicators/types.ts'

const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const instances: readonly IndicatorInstance[] = [
  { ...style, kind: 'swing-volume-profile', parameters: { bars: 8, bins: 24, left: 3, right: 3 } },
  { ...style, kind: 'footprint', parameters: { bars: 8, bins: 24 } },
  { ...style, kind: 'footprint-statistics', parameters: { bars: 8 } },
  { ...style, kind: 'large-orders', parameters: { threshold: 100_000 } },
  { ...style, kind: 'spot-net-inflow', parameters: {} },
  { ...style, kind: 'tpo', parameters: { bars: 8, bins: 24, sessionMinutes: 30 } },
  { ...style, kind: 'orderbook-profile', parameters: { bins: 24, rangePercent: 5 } },
  { ...style, kind: 'liquidity-heatmap', parameters: { bins: 24, rangePercent: 5 } },
  { ...style, kind: 'limit-order-heatmap', parameters: { bins: 24, rangePercent: 5 } },
  { ...style, kind: 'large-order-net-positions', parameters: { threshold: 100_000, rangePercent: 5 } },
  { ...style, kind: 'max-pain', parameters: { expiryRank: 1 } },
  { ...style, kind: 'smt-divergence', parameters: { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } },
]
function frame(): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT',
    pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  const candles: readonly MarketCandle[] = Array.from({ length: 10 }, (_, index) => ({ openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1, open: 100, close: 100, high: 102, low: 98,
    volume: { value: 10, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }))
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract, candles, updatedAt: 600_000,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 600_000, error: null } },
  history: [], historyStatus: 'loading', historyError: null, sources: [], now: 600_000, generation: 1 }
}

describe('免费指标引擎入口', () => {
  it('十二项新增指标缺显式采集资源时报告资源不足，不落入旧逐根公式', () => {
    const result = createIndicatorEngine({ maxCandles: 1500, warmupCandles: 1000, maxRegions: 80 }).calculate(frame(), instances)
    expect(result.map(item => [item.kind, item.status, item.reason]))
      .toEqual(instances.map(item => [item.kind, 'unavailable', 'resource-limit']))
  })

  it('已分配资源但真实来源未到时报告来源等待，不伪造空成功或等待旧历史种子', () => {
    const result = createIndicatorEngine({ maxCandles: 1500, warmupCandles: 1000, maxRegions: 80,
      analytics: { maxTrades: 2000, maxTradePages: 4, maxTradeWindowMs: 86_400_000, maxCells: 10_000 } }).calculate(frame(), instances)
    expect(result.map(item => [item.kind, item.status, item.reason]))
      .toEqual(instances.map(item => [item.kind, 'loading', 'source-pending']))
  })
})
