/** 美元本位聚合成交解析；q已包含RPI，不与nq相加。 */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { analyticsInteger, analyticsPositive, analyticsRecord } from './analytics-parse.ts'
import type { MarketAggregateTrade, MarketAggregateTradeId, MarketAggregateTrades } from './analytics-types.ts'
import type { MarketContract } from './types.ts'

/** 聚合成交读取失败的可传输类别。 */
export class AggregateTradesDataError extends Error {
  /**
   * 创建一条中文聚合成交诊断。
   * @param code - 不支持或上游不可用。
   * @param message - 中文诊断。
   */
  constructor(readonly code: 'unsupported' | 'unavailable', message: string) {
    super(message)
    this.name = 'AggregateTradesDataError'
  }
}

function invalid(field: string): never {
  throw new AggregateTradesDataError('unavailable', `聚合成交响应字段 ${field} 无效`)
}

/**
 * 解析美元本位聚合成交，按编号升序去重；同编号内容冲突时拒绝。
 * @param contract - 已确认的完整合约。
 * @param raw - aggTrades端点的外部JSON。
 * @param updatedAt - 可信本地获取时刻，Unix毫秒。
 * @returns 已验证成交；quantity为基础资产数量，buyerMaker为false表示主动买。
 */
export function parseAggregateTrades(contract: MarketContract, raw: unknown, updatedAt: number): MarketAggregateTrades {
  if (contract.product !== 'usdm') throw new AggregateTradesDataError('unsupported', '首版聚合成交仅支持美元本位合约')
  if (!Array.isArray(raw)) invalid('aggTrades')
  const entries: readonly unknown[] = raw
  const trades = new Map<MarketAggregateTradeId, MarketAggregateTrade>()
  for (const value of entries) {
    const entry = analyticsRecord(value, 'aggTrades[]', invalid)
    const id = brandNumber<MarketAggregateTradeId>(analyticsInteger(entry.a, 'a', invalid))
    const price = analyticsPositive(entry.p, 'p', invalid)
    const quantity = analyticsPositive(entry.q, 'q', invalid)
    const time = analyticsInteger(entry.T, 'T', invalid)
    const buyerMaker = entry.m
    if (typeof buyerMaker !== 'boolean') invalid('m')
    const old = trades.get(id)
    if (old !== undefined && (old.price !== price || old.quantity !== quantity || old.time !== time || old.buyerMaker !== buyerMaker)) invalid('a重复')
    trades.set(id, { id, price, quantity, time, buyerMaker })
  }
  return { product: 'usdm', symbol: contract.symbol, baseAsset: contract.baseAsset, quoteAsset: contract.quoteAsset,
    trades: [...trades.values()].sort((left, right) => left.id - right.id), updatedAt }
}
