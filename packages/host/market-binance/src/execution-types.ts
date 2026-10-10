/** 本地模拟成交使用的公开美元本位报价，十进制数保留上游原文。 */

/** 完整美元本位合约代码；不推测基础币或其他产品映射。 */
export interface ExecutionQuoteRequest {
  readonly symbol: string
}

/** 单档公开挂单，价格按计价资产计量，数量按基础资产计量。 */
export interface ExecutionQuoteLevel {
  readonly price: string
  readonly quantity: string
}

/** 交易所显式公布的价格、限价数量、市价数量及最小成交额约束。 */
export interface ExecutionQuoteRules {
  readonly priceTick: string
  readonly minPrice: string
  readonly maxPrice: string
  readonly quantityStep: string
  readonly minQuantity: string
  readonly maxQuantity: string
  readonly marketQuantityStep: string
  readonly marketMinQuantity: string
  readonly marketMaxQuantity: string
  readonly minNotional: string
}

/** 单次独立采集的完整报价；observedAt在三个响应成功完成后记录。 */
export interface ExecutionQuote {
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly marginAsset: string
  readonly contractType: string
  readonly status: 'TRADING'
  readonly observedAt: number
  /** 标记价格响应时间；盘口T存在时仍校验其整数格式。 */
  readonly exchangeTime: number
  readonly markPrice: string
  readonly bids: readonly ExecutionQuoteLevel[]
  readonly asks: readonly ExecutionQuoteLevel[]
  readonly rules: ExecutionQuoteRules
}
