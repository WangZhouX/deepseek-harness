/** 从完整逐笔成交恢复单向持仓周期，不改变持久账本与原始成交语义。 */
import type Big from 'big.js'
import { decimal } from './engine-decimal.ts'
import type { EngineTrade } from './state.ts'
import type { PaperActor, PaperClosedTrade } from './types.ts'

interface PositionCycle {
  first: EngineTrade
  remaining: Big
  openedQuantity: Big
  closedQuantity: Big
  openingAmount: Big
  closingAmount: Big
  fee: Big
  realizedPnl: Big
  actors: Map<string, PaperActor>
}

function isClosingTrade(trade: EngineTrade): trade is EngineTrade & { effect: 'close'; realizedPnl: string } {
  return trade.effect === 'close'
}

/**
 * 按持久顺序汇总归零的持仓；同合约加减仓不按操作主体拆分。
 * @param trades - 未裁剪、按实际写入顺序排列的完整成交历史。
 * @returns 按最终平仓顺序排列的独立周期记录，活动周期不返回。
 */
export function closedTrades(trades: readonly EngineTrade[]): PaperClosedTrade[] {
  const active = new Map<string, PositionCycle>()
  const completed: PaperClosedTrade[] = []
  for (const trade of trades) {
    const key = `${trade.product}:${trade.symbol}`
    let cycle = active.get(key)
    if (cycle === undefined) {
      cycle = {
        first: trade, remaining: decimal(0), openedQuantity: decimal(0), closedQuantity: decimal(0),
        openingAmount: decimal(0), closingAmount: decimal(0), fee: decimal(0), realizedPnl: decimal(0), actors: new Map(),
      }
      active.set(key, cycle)
    }
    const actorKey = `${trade.actor.kind}:${trade.actor.id}`
    if (!cycle.actors.has(actorKey)) cycle.actors.set(actorKey, trade.actor)
    cycle.fee = cycle.fee.plus(trade.fee)
    if (!isClosingTrade(trade)) {
      cycle.remaining = cycle.remaining.plus(trade.quantity)
      cycle.openedQuantity = cycle.openedQuantity.plus(trade.quantity)
      cycle.openingAmount = cycle.openingAmount.plus(trade.amount)
      continue
    }
    cycle.remaining = cycle.remaining.minus(trade.quantity)
    cycle.closedQuantity = cycle.closedQuantity.plus(trade.quantity)
    cycle.closingAmount = cycle.closingAmount.plus(trade.amount)
    cycle.realizedPnl = cycle.realizedPnl.plus(trade.realizedPnl)
    if (!cycle.remaining.eq(0)) continue
    const first = cycle.first
    completed.push({
      id: trade.id, orderId: trade.orderId, product: first.product, symbol: first.symbol, side: first.side,
      quantity: cycle.openedQuantity.toFixed(), entryPrice: cycle.openingAmount.div(cycle.openedQuantity).toFixed(),
      exitPrice: cycle.closingAmount.div(cycle.closedQuantity).toFixed(), amount: cycle.closingAmount.toFixed(),
      fee: cycle.fee.toFixed(), realizedPnl: cycle.realizedPnl.toFixed(), netPnl: cycle.realizedPnl.minus(cycle.fee).toFixed(),
      openedAt: first.occurredAt, closedAt: trade.occurredAt, actor: first.actor,
      closeActor: trade.actor, actors: [...cycle.actors.values()],
      quantityAsset: first.quantityAsset, priceAsset: first.priceAsset, amountAsset: first.amountAsset,
      feeAsset: first.feeAsset, pnlAsset: first.amountAsset,
    })
    active.delete(key)
  }
  return structuredClone(completed)
}
