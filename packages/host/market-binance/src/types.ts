/** 公开合约快照；数值缺失或非法时保留 null，时间均为 Unix 毫秒。 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** 币安两套独立的合约市场。 */
export type MarketProduct = 'usdm' | 'coinm'

/** 币安原生 K 线周期；1M 表示自然月。 */
export type CandleInterval = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '6h' | '8h' | '12h' | '1d' | '3d' | '1w' | '1M'

/** 由产品和完整 symbol 构成的合约身份，不按基础资产合并。 */
export type MarketContractId = Branded<'MarketContractId'>

/** 单一成交量字段的原始单位，禁止跨单位加总为统一成交额。 */
export interface MarketAmount {
  readonly value: number
  readonly unit: string
  readonly kind: 'base-asset' | 'quote-asset' | 'contracts'
}

/** 滚动 24 小时统计；涨跌百分比为百分数，例如 2 表示 2%。 */
export interface MarketTicker {
  readonly lastPrice: number | null
  readonly priceChangePercent: number | null
  readonly highPrice: number | null
  readonly lowPrice: number | null
  readonly volume: MarketAmount | null
  readonly quoteVolume: MarketAmount | null
  readonly baseVolume: MarketAmount | null
  readonly closeTime: number | null
}

/** 交易状态为 TRADING 的一个完整合约及可用的公开报价。 */
export interface MarketContract {
  readonly id: MarketContractId
  readonly product: MarketProduct
  readonly symbol: string
  readonly pair: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly marginAsset: string
  readonly contractType: string
  /** 原始 underlyingType；缺失时为 null，未知类别保持原样。 */
  readonly category: string | null
  /** 原始 underlyingSubType 多标签，保持顺序和原文。 */
  readonly labels: readonly string[]
  readonly ticker: MarketTicker | null
}

/** 来源的当前刷新状态；stale 表示失败或正在刷新时仍有上次成功数据。 */
export interface MarketSource {
  readonly product: MarketProduct
  readonly name: string
  readonly status: 'disabled' | 'loading' | 'ready' | 'stale' | 'error'
  readonly lastSuccessfulAt: number | null
  /** 面向诊断的中文错误；成功后清除。 */
  readonly error: string | null
}

/** 单次共享刷新后的视图；部分失败必须结合 sources 判读，不能视为空市场。 */
export interface MarketSnapshot {
  readonly contracts: readonly MarketContract[]
  readonly sources: readonly MarketSource[]
  /** 最近一个来源成功发布的时间；尚无成功来源时为 null。 */
  readonly updatedAt: number | null
}

/** 单根已验证 K 线；时间为 Unix 毫秒，成交量保留产品原始单位。 */
export interface MarketCandle {
  readonly openTime: number
  readonly closeTime: number
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
  readonly volume: MarketAmount
  readonly quoteVolume: MarketAmount | null
  readonly baseVolume: MarketAmount | null
  /** USDⓈ-M 主动买入基础资产数量；旧数据缺失或其他产品为 null。 */
  readonly takerBuyVolume?: MarketAmount | null
  /** USDⓈ-M 主动买入计价成交额；旧数据缺失或其他产品为 null。 */
  readonly takerBuyQuoteVolume?: MarketAmount | null
}

/** 完整合约的一页 K 线查询；endTime 是可选的历史结束时间。 */
export interface CandleRequest {
  readonly product: MarketProduct
  readonly symbol: string
  readonly interval: CandleInterval
  readonly limit: number
  readonly endTime?: number
}

/** 按开盘时间升序去重的 K 线结果；空数组表示上游没有该段历史。 */
export interface MarketCandles {
  readonly product: MarketProduct
  readonly symbol: string
  readonly interval: CandleInterval
  readonly contract: MarketContract
  readonly source: MarketSource
  readonly candles: readonly MarketCandle[]
  readonly updatedAt: number
}
