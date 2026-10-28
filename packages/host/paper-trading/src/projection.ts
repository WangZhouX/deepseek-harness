/** 页面与智能体共用的精确账本投影，统计读取全历史。 */
import { decimal, finances, sum } from './engine-decimal.ts'
import { closedTrades } from './closed-trades.ts'
import type { EngineOrder, EnginePosition, EngineState, EngineTrade } from './state.ts'
import type { EnginePolicy, PaperOrder, PaperPosition, PaperSnapshot, PaperStatistics, PaperTrade } from './types.ts'

/**
 * 移除持仓的内部成本与采样字段。
 * @param position - 持久化持仓。
 * @returns 独立的公开持仓记录。
 */
export function publicPosition(position: EnginePosition): PaperPosition {
  const { entryNotional: _cost, entryFees: _fees, markObservedAt: _time, ...record } = position
  return structuredClone(record)
}

/**
 * 移除委托的内部杠杆与资金预留字段。
 * @param order - 持久化委托。
 * @returns 独立的公开委托记录。
 */
export function publicOrder(order: EngineOrder): PaperOrder {
  const { leverage: _leverage, reservedMargin: _margin, reservedFee: _fee, ...record } = order
  return structuredClone(record)
}

/**
 * 移除成交的内部损益与入场费分摊字段。
 * @param trade - 持久化成交。
 * @returns 独立的公开成交记录。
 */
export function publicTrade(trade: EngineTrade): PaperTrade {
  const { realizedPnl: _realized, entryFee: _fee, ...record } = trade
  return structuredClone(record)
}

function statistics(state: EngineState, initialCapital: string, unrealized: string): PaperStatistics {
  const realized = sum(state.ledger.filter(entry => entry.type === 'realized').map(entry => entry.amount))
  const fees = sum(state.trades.map(trade => trade.fee))
  const net = realized.plus(unrealized).minus(fees)
  const closed = state.trades.filter((trade): trade is EngineTrade & { realizedPnl: string; entryFee: string } => trade.effect === 'close')
  const closedPnl = closed.map(trade => decimal(trade.realizedPnl).minus(trade.fee).minus(trade.entryFee))
  const profits = closedPnl.filter(value => value.gt(0)).reduce((total, value) => total.plus(value), decimal(0))
  const losses = closedPnl.filter(value => value.lt(0)).reduce((total, value) => total.minus(value), decimal(0))
  const symbols = new Set([...state.trades.map(trade => trade.symbol), ...state.positions.map(position => position.symbol)])
  return {
    netPnl: net.toFixed(), returnPercent: net.div(initialCapital).times(100).toFixed(), maxDrawdownPercent: state.maxDrawdownPercent,
    winRatePercent: closed.length === 0 ? '0' : decimal(closedPnl.filter(value => value.gt(0)).length).div(closed.length).times(100).toFixed(),
    closedTrades: closed.length, profitFactor: losses.eq(0) ? null : profits.div(losses).toFixed(),
    contracts: [...symbols].map(symbol => ({
      symbol, trades: state.trades.filter(trade => trade.symbol === symbol).length,
      pnl: sum(state.trades.filter(trade => trade.symbol === symbol).map(trade => decimal(trade.realizedPnl === null ? '0' : trade.realizedPnl).minus(trade.fee).toFixed()))
        .plus(sum(state.positions.filter(position => position.symbol === symbol).map(position => position.unrealizedPnl))).toFixed(),
    })),
  }
}

/**
 * 从完整账本计算汇总，只裁剪返回的最近历史。
 * @param state - 最近已提交账本。
 * @param policy - 已验证的部署规则。
 * @param now - 投影时刻Unix毫秒。
 * @param historyLimit - 各类最近历史的最大记录数。
 * @returns 金额全部为十进制字符串的账户快照。
 */
export function project(state: EngineState, policy: EnginePolicy, now: number, historyLimit: number): PaperSnapshot {
  const money = finances(state)
  const account = state.account
  const completed = closedTrades(state.trades)
  const histories = [state.orders, state.trades, completed, state.ledger, state.risk, state.equity]
  const recentOrders = new Set(state.orders.filter(order => order.status !== 'new').slice(-historyLimit).map(order => order.id))
  return {
    account: account === null ? null : {
      name: account.name, asset: account.asset, initialCapital: account.initialCapital,
      balance: account.balance, equity: money.equity.toFixed(), available: money.available.toFixed(),
      margin: money.margin.toFixed(), frozen: money.frozen.toFixed(), unrealizedPnl: money.unrealized.toFixed(),
      realizedPnl: sum(state.ledger.filter(entry => entry.type === 'realized').map(entry => entry.amount)).toFixed(),
      fees: sum(state.trades.map(trade => trade.fee)).toFixed(), funding: '0',
    },
    positions: state.positions.map(publicPosition),
    orders: state.orders.filter(order => order.status === 'new' || recentOrders.has(order.id)).map(publicOrder),
    trades: state.trades.slice(-historyLimit).map(publicTrade), closedTrades: completed.slice(-historyLimit),
    ledger: structuredClone(state.ledger.slice(-historyLimit)),
    risk: structuredClone(state.risk.slice(-historyLimit)), equity: structuredClone(state.equity.slice(-historyLimit)),
    statistics: account === null ? null : statistics(state, account.initialCapital, money.unrealized.toFixed()),
    meta: {
      revision: state.revision, asOf: state.updatedAt,
      pricingStatus: state.positions.length === 0 ? 'empty' : state.positions.some(position => position.markObservedAt > now || now - position.markObservedAt > policy.quoteMaxAgeMs) ? 'stale' : 'fresh',
      historyLimit, historyTruncated: state.equityTruncated || histories.some(history => history.length > historyLimit),
      policy: { makerFeeRate: policy.makerFeeRate, takerFeeRate: policy.takerFeeRate, maxLeverage: policy.maxLeverage,
        marginModel: 'simplified-cross', fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' },
    },
  }
}
