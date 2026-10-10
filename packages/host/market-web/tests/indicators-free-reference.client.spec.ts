/** 现货成交额差、当前期权最大痛点及精确对齐双合约结构的真实来源回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles, MarketOptionChain, MarketOptionContract, MarketSpotCandles } from '@deepseek-ai/dsh-host-market-binance'
import { calculateFreeReference } from '../src/indicators/free-reference.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig, IndicatorSupplementalSource } from '../src/indicators/types.ts'

const minute = 60_000
const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const config: IndicatorRuntimeConfig = { maxCandles: 1000, warmupCandles: 100, maxRegions: 80,
  analytics: { maxTrades: 1000, maxTradePages: 10, maxTradeWindowMs: 3_600_000, maxCells: 4000 } }
const spot: IndicatorInstance = { ...style, kind: 'spot-net-inflow', parameters: {} }
const pain: IndicatorInstance = { ...style, kind: 'max-pain', parameters: { expiryRank: 1 } }
const smt: IndicatorInstance = { ...style, kind: 'smt-divergence', parameters: { peerSymbol: 'ETHUSDT', left: 1, right: 1, minSeparation: 2, maxSeparation: 20 } }

function candle(index: number, close: number, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: close, close, high: close + 1, low: close - 1,
    volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 100, unit: 'USDT', kind: 'quote-asset' },
    baseVolume: null, takerBuyQuoteVolume: { value: 60, unit: 'USDT', kind: 'quote-asset' }, ...fields }
}
function frame(closes: readonly number[] = [10, 11, 12], now = 150_000): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: now, error: null },
    candles: closes.map((close, index) => candle(index, close)), updatedAt: now },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now, generation: 1 }
}
function source<Data>(data: Data | null, status: IndicatorSupplementalSource<Data>['status'] = 'ready'): IndicatorSupplementalSource<Data> {
  return { data, status, error: status === 'error' ? '来源失败' : null, generation: 1 }
}
function spotFrame(input = frame(), candles = input.market.candles): IndicatorFrame {
  const data: MarketSpotCandles = { symbol: input.market.symbol, baseAsset: input.market.contract.baseAsset,
    quoteAsset: input.market.contract.quoteAsset, candles, updatedAt: input.now }
  return { ...input, supplemental: { spot: source(data) } }
}
function option(strike: number, side: 'CALL' | 'PUT', openInterest: number | null): MarketOptionContract {
  return { symbol: `BTC-${strike}-${side}` as MarketOptionContract['symbol'], strike, side, openInterest, expiryDate: 86_400_000, unit: 1 }
}
function optionFrame(input = frame(), contracts = [option(10, 'CALL', 1), option(20, 'PUT', 2)], observedAt = 140_000): IndicatorFrame {
  const data: MarketOptionChain = { underlying: 'BTC', quoteAsset: 'USDT', expiryDate: 86_400_000, contracts, observedAt }
  return { ...input, supplemental: { options: source(data) } }
}
function peerFrame(input: IndicatorFrame, peerCloses: readonly number[]): IndicatorFrame {
  const peer: MarketCandles = { ...input.market, symbol: 'ETHUSDT', contract: { ...input.market.contract,
    id: 'usdm:ETHUSDT' as MarketCandles['contract']['id'], symbol: 'ETHUSDT', pair: 'ETHUSDT', baseAsset: 'ETH' },
  candles: peerCloses.map((close, index) => candle(index, close)) }
  return { ...input, supplemental: { reference: source(peer) } }
}

describe('免费辅助来源的状态和资源', () => {
  it('其它指标不接管，未注入资源的辅助计算拒绝运行', () => {
    expect(calculateFreeReference({ ...style, kind: 'volume', parameters: {} }, frame(), config)).toBeNull()
    expect(calculateFreeReference(spot, frame(), { maxCandles: 100, warmupCandles: 20, maxRegions: 20 }))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit' })
    expect(calculateFreeReference(spot, frame(), { ...config, maxCandles: 1 })?.reason).toBe('resource-limit')
  })

  it.each([spot, pain, smt])('缺少辅助来源保持等待：$kind', (instance) => {
    expect(calculateFreeReference(instance, frame(), config)).toMatchObject({ status: 'loading', reason: 'source-pending' })
  })

  it.each(['loading', 'error', 'unavailable'] as const)('来源状态不冒充ready：%s', (status) => {
    const input = { ...frame(), supplemental: { spot: source<MarketSpotCandles>(null, status) } }
    expect(calculateFreeReference(spot, input, config)?.status).toBe(status)
  })

  it('ready但尚无payload仍保持等待，不伪造空成功', () => {
    expect(calculateFreeReference(spot, { ...frame(), supplemental: { spot: source<MarketSpotCandles>(null) } }, config))
      .toMatchObject({ status: 'loading', reason: 'source-pending' })
  })
})

describe('现货真实主动买卖成交额差', () => {
  it('有限巨大成交额保持可表达差值，真正溢出的差值整项留白', () => {
    const huge = candle(0, 10, { quoteVolume: { value: 1e308, unit: 'USDT', kind: 'quote-asset' },
      takerBuyQuoteVolume: { value: 1e308, unit: 'USDT', kind: 'quote-asset' } })
    expect(calculateFreeReference(spot, spotFrame(frame([10], minute), [huge]), config)!.series[0]!.points[0]!.value).toBe(1e308)
    const overflow = { ...huge, quoteVolume: { value: 1, unit: 'USDT', kind: 'quote-asset' as const } }
    expect(calculateFreeReference(spot, spotFrame(frame([10], minute), [overflow]), config))
      .toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
  })

  it('只按同轴柱计算，正负量保持计价单位，当前柱仍标暂定', () => {
    const input = frame()
    const rows = [candle(0, 10), candle(1, 11, { takerBuyQuoteVolume: { value: 20, unit: 'USDT', kind: 'quote-asset' } }), candle(2, 12)]
    const result = calculateFreeReference(spot, spotFrame(input, rows), config)!
    expect(result).toMatchObject({ status: 'ready', placement: 'pane', unit: 'USDT' })
    expect(result.series[0]).toMatchObject({ key: 'buy-sell-delta', type: 'histogram', colorIndex: 0, negativeColorIndex: 1 })
    expect(result.series[0]!.points).toEqual([
      { openTime: 0, value: 20, confirmedAt: minute }, { openTime: minute, value: -60, confirmedAt: 2 * minute },
      { openTime: 2 * minute, value: 20, confirmedAt: 3 * minute },
    ])
  })

  it('身份或时间不匹配时不借合约或相邻现货柱补齐', () => {
    const input = spotFrame()
    const data = input.supplemental!.spot!.data!
    for (const changed of [{ ...data, symbol: 'ETHUSDT' }, { ...data, baseAsset: 'ETH' }, { ...data, quoteAsset: 'USDC' }]) {
      expect(calculateFreeReference(spot, { ...input, supplemental: { spot: source(changed) } }, config))
        .toMatchObject({ status: 'unavailable', reason: 'reference-misaligned', series: [] })
    }
    const partial = calculateFreeReference(spot, spotFrame(frame(), [candle(0, 10), candle(1, 11, { closeTime: 120_000 })]), config)!
    expect(partial.reason).toBe('reference-misaligned')
    expect(partial.series[0]!.points).toHaveLength(1)
  })

  it('主动额、总额及单位缺失保留留白，真零额仍可用', () => {
    for (const missing of [{ takerBuyQuoteVolume: null }, { quoteVolume: null },
      { takerBuyQuoteVolume: { value: 60, unit: 'BTC', kind: 'quote-asset' as const } },
      { quoteVolume: { value: 100, unit: 'USDT', kind: 'base-asset' as const } }]) {
      const result = calculateFreeReference(spot, spotFrame(frame([10], minute), [candle(0, 10, missing)]), config)!
      expect(result).toMatchObject({ status: 'unavailable', reason: 'taker-data-missing' })
      expect(result.series[0]!.points).toEqual([])
    }
    const { takerBuyQuoteVolume: _omitted, ...withoutBuy } = candle(0, 10)
    expect(calculateFreeReference(spot, spotFrame(frame([10], minute), [withoutBuy]), config)?.reason).toBe('taker-data-missing')
    const zero = candle(0, 10, { quoteVolume: { value: 0, unit: 'USDT', kind: 'quote-asset' },
      takerBuyQuoteVolume: { value: 0, unit: 'USDT', kind: 'quote-asset' } })
    expect(calculateFreeReference(spot, spotFrame(frame([10], minute), [zero]), config)!.series[0]!.points[0]!.value).toBe(0)
    expect(calculateFreeReference(spot, spotFrame(frame([])), config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeReference(spot, spotFrame(frame([10, 11, 12], minute)), config)!.series[0]!.points).toHaveLength(2)
  })
})

describe('完整单到期期权链最大痛点', () => {
  it('赔付溢出时不把首候选冒充最小值，正常缩放后的相同比例正确计算', () => {
    const overflow = optionFrame(frame(), [option(10, 'CALL', 1e308), option(20, 'PUT', 1.5e308)])
    expect(calculateFreeReference(pain, overflow, config)).toMatchObject({ status: 'unavailable', reason: 'resource-limit', series: [] })
    const finite = optionFrame(frame(), [option(10, 'CALL', 10), option(20, 'PUT', 15)])
    expect(calculateFreeReference(pain, finite, config)!.series[0]!.points[0]!.value).toBe(20)
  })

  it('计算所有实际候选行权价的总内在赔付，只展示当前已观察点', () => {
    const result = calculateFreeReference(pain, optionFrame(), config)!
    expect(result).toMatchObject({ status: 'ready', placement: 'overlay', unit: 'USDT' })
    expect(result.series[0]!.points).toEqual([{ openTime: 120_000, value: 20, confirmedAt: 140_000 }])
    expect(result.summaries).toEqual([{ key: 'max-pain', value: 20, unit: 'USDT', observedAt: 140_000 }])
    expect(result.profile).toBeUndefined()
    const tied = optionFrame(frame(), [option(10, 'CALL', 1), option(20, 'PUT', 1), option(10, 'PUT', 0)])
    expect(calculateFreeReference(pain, tied, config)!.series[0]!.points[0]!.value).toBe(10)
    const zero = optionFrame(frame(), [option(10, 'CALL', 0), option(20, 'PUT', 0)])
    expect(calculateFreeReference(pain, zero, config)!.series[0]!.points[0]!.value).toBe(10)
  })

  it('缺OI、空链或混到期拒绝计算，unit不支持和非标的不能混入', () => {
    for (const rows of [[option(10, 'CALL', null), option(20, 'PUT', 2)], [],
      [{ ...option(10, 'CALL', 1), expiryDate: 172_800_000 }, option(20, 'PUT', 2)]]) {
      expect(calculateFreeReference(pain, optionFrame(frame(), rows), config))
        .toMatchObject({ status: 'unavailable', reason: 'option-oi-incomplete', series: [] })
    }
    expect(calculateFreeReference(pain, optionFrame(frame(), [{ ...option(10, 'CALL', 1), unit: 0.1 }]), config))
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-underlying' })
    const unsupported = frame()
    expect(calculateFreeReference(pain, { ...unsupported, market: { ...unsupported.market,
      contract: { ...unsupported.market.contract, baseAsset: 'SOL' } } }, config)?.reason).toBe('unsupported-underlying')
    const coinm = { ...unsupported, market: { ...unsupported.market, product: 'coinm' as const,
      contract: { ...unsupported.market.contract, product: 'coinm' as const, quoteAsset: 'USD' } } }
    expect(calculateFreeReference(pain, coinm, config)?.reason).toBe('unsupported-product')
    expect(calculateFreeReference(pain, optionFrame(), { ...config, analytics: { ...config.analytics!, maxCells: 1 } })?.reason)
      .toBe('resource-limit')
  })

  it('未来快照或到期后不会制造历史曲线，滚动新柱保留真实观察时刻', () => {
    expect(calculateFreeReference(pain, optionFrame(frame(), undefined, 160_000), config))
      .toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeReference(pain, optionFrame(frame([10, 11, 12], 180_000)), config)?.status).toBe('warming')
    expect(calculateFreeReference(pain, optionFrame(frame([10], 86_400_000)), config)?.reason).toBe('option-oi-incomplete')
    const rolling = optionFrame(frame([10, 11, 12, 13], 210_000))
    expect(calculateFreeReference(pain, rolling, config)!.series[0]!.points[0])
      .toEqual({ openTime: 180_000, value: 20, confirmedAt: 180_000 })
    expect(calculateFreeReference(pain, rolling, config)!.summaries![0]!.observedAt).toBe(140_000)
    const mismatch = optionFrame()
    const wrongUnderlying = { ...mismatch.supplemental!.options!.data!, underlying: 'ETH' as const }
    expect(calculateFreeReference(pain, { ...mismatch, supplemental: { options: source(wrongUnderlying) } }, config)?.reason)
      .toBe('unsupported-underlying')
  })
})

describe('精确对齐双合约的本地SMT背离', () => {
  it('两侧真实观察都过收盘才确认，晚到辅助回调不能把旧形成柱冒充最终柱', () => {
    const input = peerFrame(frame([10, 12, 10, 13, 10], 301_000), [20, 22, 20, 22, 20])
    const stalePrimary = { ...input, market: { ...input.market, updatedAt: 299_000 } }
    expect(calculateFreeReference(smt, stalePrimary, config)!.markers).toEqual([])
    const peer = input.supplemental!.reference!.data!
    const stalePeer = { ...input, supplemental: { reference: source({ ...peer, updatedAt: 299_000 }) } }
    expect(calculateFreeReference(smt, stalePeer, config)!.markers).toEqual([])
    expect(calculateFreeReference(smt, input, config)!.markers).toHaveLength(1)
    const finalCorrection = { ...input, market: { ...input.market,
      candles: input.market.candles.map(row => row.openTime === 4 * minute ? { ...row, high: 15 } : row) } }
    expect(calculateFreeReference(smt, finalCorrection, config)!.markers).toEqual([])
  })

  it('主合约更低低点且参照未更低，只在右确认闭合时发布独立价格段', () => {
    const input = peerFrame(frame([10, 8, 10, 7, 10], 5 * minute), [20, 18, 20, 19, 20])
    const result = calculateFreeReference(smt, input, config)!
    expect(result).toMatchObject({ status: 'ready', unit: 'USDT' })
    expect(result.markers).toEqual([expect.objectContaining({ openTime: 4 * minute, confirmedAt: 5 * minute,
      labelKey: 'bullish-divergence', direction: 'up', colorIndex: 0 })])
    expect(result.segments).toEqual([expect.objectContaining({ from: minute, to: 3 * minute, fromValue: 7, toValue: 6,
      confirmedAt: 5 * minute })])
    expect(calculateFreeReference(smt, { ...input, now: 5 * minute - 1 }, config)!.markers).toEqual([])
  })

  it('主合约更高高点且参照持平也属不确认，两者同涨或间隔不适用不报', () => {
    const primary = frame([10, 12, 10, 13, 10], 5 * minute)
    expect(calculateFreeReference(smt, peerFrame(primary, [20, 22, 20, 22, 20]), config)!.markers![0])
      .toMatchObject({ labelKey: 'bearish-divergence', direction: 'down', colorIndex: 1 })
    expect(calculateFreeReference(smt, peerFrame(primary, [20, 22, 20, 23, 20]), config)!.markers).toEqual([])
    for (const parameters of [{ ...smt.parameters, minSeparation: 3 }, { ...smt.parameters, minSeparation: 1, maxSeparation: 1 }]) {
      expect(calculateFreeReference({ ...smt, parameters }, peerFrame(primary, [20, 22, 20, 22, 20]), config)!.markers).toEqual([])
    }
    expect(calculateFreeReference(smt, peerFrame(frame([10, 10, 10, 10, 10], 5 * minute), [20, 20, 20, 20, 20]), config)!.status).toBe('ready')
  })

  it('身份、周期、计价和缺失确认窗不精确对齐时拒绝借邻柱', () => {
    const input = peerFrame(frame([10, 8, 10, 7, 10], 5 * minute), [20, 18, 20, 19, 20])
    const peer = input.supplemental!.reference!.data!
    for (const changed of [{ ...peer, symbol: 'SOLUSDT' }, { ...peer, product: 'coinm' as const },
      { ...peer, interval: '3m' as const }, { ...peer, contract: { ...peer.contract, quoteAsset: 'USDC' } }]) {
      expect(calculateFreeReference(smt, { ...input, supplemental: { reference: source(changed) } }, config)?.reason).toBe('reference-misaligned')
    }
    for (const changed of [peer.candles.filter(row => row.openTime !== 2 * minute),
      peer.candles.map(row => row.openTime === 3 * minute ? { ...row, closeTime: row.closeTime - 1 } : row)]) {
      const result = calculateFreeReference(smt, { ...input, supplemental: { reference: source({ ...peer, candles: changed }) } }, config)!
      expect(result).toMatchObject({ status: 'unavailable', reason: 'reference-misaligned', markers: [] })
    }
    expect(calculateFreeReference({ ...smt, parameters: { ...smt.parameters, peerSymbol: 'BTCUSDT' } }, input, config)?.reason)
      .toBe('reference-same-symbol')
    expect(calculateFreeReference(smt, { ...input, market: { ...input.market, product: 'coinm' } }, config)?.reason).toBe('unsupported-product')
  })

  it('主合约断档不连接两端，历史不齐时仍诚实预热，原输入不可变', () => {
    const input = peerFrame(frame([10, 8, 10, 7, 10], 5 * minute), [20, 18, 20, 19, 20])
    const gap = { ...input, market: { ...input.market, candles: input.market.candles.filter(row => row.openTime !== 2 * minute) } }
    expect(calculateFreeReference(smt, gap, config)!.markers).toEqual([])
    expect(calculateFreeReference(smt, gap, config)!.status).toBe('warming')
    const mature = peerFrame(frame([10, 8, 10, 7, 10, 8, 10], 7 * minute), [20, 18, 20, 19, 20, 19, 20])
    const laterGap = { ...mature, market: { ...mature.market, candles: mature.market.candles.filter(row => row.openTime !== 4 * minute) } }
    expect(calculateFreeReference(smt, laterGap, config)!.status).toBe('warming')
    const cold = peerFrame(frame([10, 8], 2 * minute), [20, 18])
    expect(calculateFreeReference(smt, cold, config)).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(calculateFreeReference(smt, { ...cold, historyStatus: 'loading' }, config)?.status).toBe('loading')
    expect(calculateFreeReference(smt, { ...cold, historyStatus: 'error' }, config)?.status).toBe('error')
    expect(calculateFreeReference(smt, peerFrame(frame([], minute), []), config)?.status).toBe('warming')
    expect(calculateFreeReference(smt, { ...input, now: minute }, config)!.markers).toEqual([])
    const before = structuredClone(input)
    calculateFreeReference(smt, input, config)
    expect(input).toEqual(before)
  })
})
