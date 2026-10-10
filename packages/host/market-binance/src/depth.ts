/** 美元本位普通盘口解析；普通盘口不包含RPI挂单。 */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { analyticsInteger, analyticsPositive, analyticsRecord } from './analytics-parse.ts'
import type { MarketDepthLevel, MarketDepthSnapshot, MarketDepthUpdateId } from './analytics-types.ts'
import type { MarketContract } from './types.ts'

/** 盘口读取失败的可传输类别。 */
export class DepthDataError extends Error {
  /**
   * 创建一条中文盘口诊断。
   * @param code - 不支持或上游不可用。
   * @param message - 中文诊断。
   */
  constructor(readonly code: 'unsupported' | 'unavailable', message: string) {
    super(message)
    this.name = 'DepthDataError'
  }
}

function invalid(field: string): never {
  throw new DepthDataError('unavailable', `盘口响应字段 ${field} 无效`)
}

function levels(value: unknown, field: 'bids' | 'asks'): MarketDepthLevel[] {
  if (!Array.isArray(value)) invalid(field)
  const entries: readonly unknown[] = value
  const result: MarketDepthLevel[] = []
  const prices = new Set<number>()
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) invalid(`${field}[]`)
    const pair: readonly unknown[] = entry
    const price = analyticsPositive(pair[0], `${field}[].price`, invalid)
    const quantity = analyticsPositive(pair[1], `${field}[].quantity`, invalid)
    if (prices.has(price)) invalid(`${field}[].price`)
    prices.add(price)
    result.push({ price, quantity })
  }
  return result.sort((left, right) => field === 'bids' ? right.price - left.price : left.price - right.price)
}

/**
 * 解析美元本位普通盘口，买档降序、卖档升序；重复或交叉价档拒绝。
 * @param contract - 已确认的完整合约。
 * @param raw - depth端点的外部JSON。
 * @param observedAt - 可信本地采样时刻，Unix毫秒。
 * @returns 已验证盘口；exchangeTime只采用T，缺失时为null。
 */
export function parseDepth(contract: MarketContract, raw: unknown, observedAt: number): MarketDepthSnapshot {
  if (contract.product !== 'usdm') throw new DepthDataError('unsupported', '首版盘口仅支持美元本位合约')
  const response = analyticsRecord(raw, 'depth', invalid)
  const updateId = brandNumber<MarketDepthUpdateId>(analyticsInteger(response.lastUpdateId, 'lastUpdateId', invalid))
  const exchangeTime = response.T === undefined || response.T === null ? null : analyticsInteger(response.T, 'T', invalid)
  const bids = levels(response.bids, 'bids')
  const asks = levels(response.asks, 'asks')
  const bestBid = bids[0]
  const bestAsk = asks[0]
  if (bestBid !== undefined && bestAsk !== undefined && bestBid.price >= bestAsk.price) invalid('spread')
  return { product: 'usdm', symbol: contract.symbol, baseAsset: contract.baseAsset, quoteAsset: contract.quoteAsset,
    observedAt, exchangeTime, updateId, bids, asks }
}
