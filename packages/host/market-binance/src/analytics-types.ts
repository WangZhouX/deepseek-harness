/** 免费公开数据的查询与单位；首版盘口和逐笔仅支持美元本位。 */
import type { Branded, BrandedNumber } from '@deepseek-ai/dsh-brand'
import type { CandleInterval, MarketCandle, MarketProduct } from './types.ts'

/** 交易所盘口快照的更新编号，不与聚合成交编号混用。 */
export type MarketDepthUpdateId = BrandedNumber<'MarketDepthUpdateId'>

/** 同一合约内唯一的聚合成交编号。 */
export type MarketAggregateTradeId = BrandedNumber<'MarketAggregateTradeId'>

/** 交易所完整期权代码，不与现货或合约代码混用。 */
export type MarketOptionSymbol = Branded<'MarketOptionSymbol'>

/** 当前完整合约的盘口读取请求。 */
export interface MarketDepthRequest {
  readonly product: MarketProduct
  readonly symbol: string
}

/** 单档挂单；price 为计价资产价格，quantity 为基础资产数量。 */
export interface MarketDepthLevel {
  readonly price: number
  readonly quantity: number
}

/** 美元本位普通盘口快照；排除RPI，交易所时间缺失时保留null。 */
export interface MarketDepthSnapshot {
  readonly product: 'usdm'
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly observedAt: number
  readonly exchangeTime: number | null
  readonly updateId: MarketDepthUpdateId
  readonly bids: readonly MarketDepthLevel[]
  readonly asks: readonly MarketDepthLevel[]
}

/** 自本地开始采样后保留的盘口历史，不代表交易所历史回补。 */
export interface MarketDepthHistory {
  readonly product: 'usdm'
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly sampleIntervalMs: number
  readonly startedAt: number
  readonly snapshots: readonly MarketDepthSnapshot[]
  readonly updatedAt: number
}

/** 聚合成交查询；时间区间和起始编号的互斥由读取服务验证。 */
export interface AggregateTradeRequest {
  readonly product: MarketProduct
  readonly symbol: string
  readonly startTime?: number
  readonly endTime?: number
  readonly fromId?: MarketAggregateTradeId
}

/** 一笔聚合成交；quantity已含RPI，buyerMaker为false表示主动买。 */
export interface MarketAggregateTrade {
  readonly id: MarketAggregateTradeId
  readonly price: number
  readonly quantity: number
  readonly time: number
  readonly buyerMaker: boolean
}

/** 同一美元本位合约的聚合成交，按编号升序去重。 */
export interface MarketAggregateTrades {
  readonly product: 'usdm'
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly trades: readonly MarketAggregateTrade[]
  readonly updatedAt: number
}

/** 现货K线查询；symbol由现货exchangeInfo确认。 */
export interface SpotCandleRequest {
  readonly symbol: string
  readonly interval: CandleInterval
  readonly limit: number
  readonly endTime?: number
}

/** 已确认现货资产及原始单位的K线结果。 */
export interface MarketSpotCandles {
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly candles: readonly MarketCandle[]
  readonly updatedAt: number
}

/** 指定标的按到期日升序编号的期权链请求；1表示最近到期。 */
export interface OptionChainRequest {
  readonly underlying: 'BTC' | 'ETH'
  readonly expiryRank: number
}

/** 已确认的期权元信息；到期时间为Unix毫秒，持仓缺失时为null。 */
export interface MarketOptionContract {
  readonly symbol: MarketOptionSymbol
  readonly strike: number
  readonly side: 'CALL' | 'PUT'
  readonly expiryDate: number
  readonly unit: number
  readonly openInterest: number | null
}

/** 单一标的和到期日的USDT期权链，不混合跨期持仓。 */
export interface MarketOptionChain {
  readonly underlying: 'BTC' | 'ETH'
  readonly quoteAsset: 'USDT'
  readonly expiryDate: number
  readonly contracts: readonly MarketOptionContract[]
  readonly observedAt: number
}
