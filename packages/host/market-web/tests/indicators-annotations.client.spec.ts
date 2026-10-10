/** 注释确认时刻、原始端点及有界保留的独立回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorFrame, IndicatorMarker, IndicatorSegment, IndicatorZone } from '../src/indicators/types.ts'
import { projectAnnotations } from '../src/indicators/annotations.ts'

const minute = 60_000
function frame(indices: readonly number[], now = 10 * minute): IndicatorFrame {
  const candles: readonly MarketCandle[] = indices.map(index => ({ openTime: index * minute, closeTime: (index + 1) * minute - 1,
    open: 10, high: 12, low: 8, close: 11, volume: { value: 1, kind: 'base-asset', unit: 'BTC' }, quoteVolume: null, baseVolume: null }))
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT',
    pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract, candles, updatedAt: 1,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null } },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now, generation: 1 }
}
function marker(id: string, openTime: number, confirmedAt = openTime + minute): IndicatorMarker {
  return { id, openTime, confirmedAt, value: 10, labelKey: 'buy', direction: 'up', colorIndex: 0 }
}
function segment(id: string, from: number, to: number, confirmedAt = to + minute): IndicatorSegment {
  return { id, from, to, fromValue: 10, toValue: 12, confirmedAt, labelKey: 'trend-support', direction: 'up', colorIndex: 0 }
}
function zone(id: string, from: number, to: number, updatedAt = from + minute): IndicatorZone {
  return { id, from, to, lower: 9, upper: 11, confirmedAt: from + minute, updatedAt,
    kind: 'support', strength: 1, status: 'active', colorIndex: 0 }
}

describe('注释投影', () => {
  it('标记只落在真实可视柱，右侧确认和最后输入上界都必须已到达', () => {
    const closed = marker('closed', minute, 3 * minute)
    const result = projectAnnotations(frame([1, 2], 3 * minute), { markers: [
      marker('history', 0), closed, marker('gap', 1.5 * minute), marker('future', 2 * minute, 4 * minute),
    ], segments: [], zones: [] }, 8)
    expect(result.markers).toEqual([closed])
    expect(result.orderedMarkers.map(item => item.id)).toEqual(['history', 'gap', 'closed'])
    expect(projectAnnotations(frame([1, 2], 3 * minute - 1), { markers: [closed], segments: [], zones: [] }, 8).markers).toEqual([])
  })

  it('同id保留最后已确认修订，未收盘修订不抹去上一可信线段', () => {
    const first = segment('line', 0, 2 * minute, 2 * minute)
    const revised = { ...first, toValue: 13 }
    const provisional = { ...revised, toValue: 99, confirmedAt: 4 * minute }
    const result = projectAnnotations(frame([1, 2]), { markers: [marker('buy', minute), { ...marker('buy', minute), value: 15 }],
      segments: [first, revised, provisional], zones: [] }, 8)
    expect(result.markers[0]?.value).toBe(15)
    expect(result.segments).toEqual([revised])
    expect(result.segments[0]).toMatchObject({ from: 0, to: 2 * minute, fromValue: 10, toValue: 13 })
  })

  it('线段和价格带按可视范围相交保留真实端点，强度更新不能来自未来', () => {
    const crossing = segment('crossing', 0, 5 * minute, minute)
    const priceZone = zone('zone', 0, 5 * minute)
    const result = projectAnnotations(frame([2, 3]), { markers: [], segments: [crossing,
      segment('left', 0, minute, minute), segment('right', 5 * minute, 6 * minute, minute)],
    zones: [priceZone, zone('early', 0, minute), zone('future-strength', 0, 5 * minute, 5 * minute)] }, 8)
    expect(result.segments).toEqual([crossing])
    expect(result.zones).toEqual([priceZone])
  })

  it('非有限坐标留白，空轴不发布图形，完整结果按资源上限保留近期项', () => {
    const markers = [marker('a', 0), marker('b', minute), marker('c', 2 * minute),
      { ...marker('bad', 2 * minute), value: Infinity }]
    const segments = [segment('a', 0, minute), segment('b', minute, 2 * minute),
      { ...segment('bad', 0, minute), fromValue: NaN }]
    const zones = [zone('a', 0, 2 * minute), zone('b', minute, 2 * minute),
      { ...zone('bad', 0, 2 * minute), lower: -Infinity }]
    const result = projectAnnotations(frame([0, 1, 2]), { markers, segments, zones }, 1)
    expect(result.markers.map(item => item.id)).toEqual(['c'])
    expect(result.segments.map(item => item.id)).toEqual(['b'])
    expect(result.zones.map(item => item.id)).toEqual(['b'])
    const noAxis = projectAnnotations(frame([]), { markers, segments, zones }, 8)
    expect(noAxis.markers).toEqual([])
    expect(noAxis.segments).toEqual([])
    expect(noAxis.zones).toEqual([])
  })
})
