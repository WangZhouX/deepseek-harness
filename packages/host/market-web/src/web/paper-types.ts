/** 模拟交易人用页面的展示快照与配置草稿；不包含交易执行或持久化协议。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { PaperActor as LedgerActor } from '@deepseek-ai/dsh-host-paper-trading/types'
import type { PaperView } from './paper-navigation.ts'

/** 展示记录的稳定编号。 */
export type PaperRecordId = Branded<'PaperRecordId'>
/** 提供表格的模拟栏目。 */
export type PaperTableView = Exclude<PaperView, 'overview' | 'decisions' | 'statistics' | 'settings'>
/** 操作来源展示信息。 */
export type PaperActor = Readonly<LedgerActor>
/** 合约持仓方向。 */
export type PaperSide = 'long' | 'short'
/** 账户汇总展示值，金额单位由asset指定。 */
export interface PaperAccount {
  readonly name: string
  readonly asset: string
  readonly initialCapital: number
  readonly balance: number
  readonly equity: number
  readonly available: number
  readonly margin: number
  readonly frozen: number
  readonly unrealizedPnl: number
  readonly realizedPnl: number
  readonly fees: number
  readonly funding: number
}
/** 持仓展示记录。 */
export interface PaperPosition {
  readonly id: PaperRecordId
  readonly product: 'usdm' | 'coinm'
  readonly symbol: string
  readonly side: PaperSide
  readonly quantity: number
  readonly entryPrice: number
  readonly markPrice: number
  readonly unrealizedPnl: number
  readonly margin: number
  readonly leverage: number
  readonly openedAt: number
  readonly actor: PaperActor
  readonly takeProfit: number | null
  readonly stopLoss: number | null
  readonly quantityAsset: string
  readonly priceAsset: string
  readonly marginAsset: string
  readonly pnlAsset: string
}
/** 委托展示记录，数量单位由quantityAsset指定。 */
export interface PaperOrder {
  readonly id: PaperRecordId
  readonly product: 'usdm' | 'coinm'
  readonly symbol: string
  readonly side: PaperSide
  readonly type: 'market' | 'limit' | 'stop'
  readonly price: number | null
  readonly quantity: number
  readonly filled: number
  readonly quantityAsset: string
  readonly status: 'new' | 'partial' | 'filled' | 'cancelled'
  readonly createdAt: number
  readonly actor: PaperActor
  readonly priceAsset: string
}
/** 成交展示记录。 */
export interface PaperTrade {
  readonly id: PaperRecordId
  readonly orderId: PaperRecordId
  readonly product: 'usdm' | 'coinm'
  readonly symbol: string
  readonly side: PaperSide
  readonly price: number
  readonly quantity: number
  readonly amount: number
  readonly fee: number
  readonly occurredAt: number
  readonly actor: PaperActor
  readonly quantityAsset: string
  readonly priceAsset: string
  readonly amountAsset: string
  readonly feeAsset: string
}
/** 已完全平仓的交易展示记录；fee为开平仓手续费合计，netPnl为扣费后的已实现盈亏。 */
export interface PaperClosedTrade {
  readonly id: PaperRecordId
  readonly orderId: PaperRecordId
  readonly product: 'usdm' | 'coinm'
  readonly symbol: string
  readonly side: PaperSide
  readonly quantity: number
  readonly entryPrice: number
  readonly exitPrice: number
  readonly amount: number
  readonly fee: number
  readonly realizedPnl: number
  readonly netPnl: number
  readonly openedAt: number
  readonly closedAt: number
  readonly actor: PaperActor
  readonly closeActor: PaperActor
  readonly actors: readonly PaperActor[]
  readonly quantityAsset: string
  readonly priceAsset: string
  readonly amountAsset: string
  readonly feeAsset: string
  readonly pnlAsset: string
}
/** 资金流水展示记录。 */
export interface PaperLedgerEntry {
  readonly id: PaperRecordId
  readonly type: 'initial' | 'realized' | 'fee' | 'funding' | 'adjustment'
  readonly asset: string
  readonly amount: number
  readonly balance: number
  readonly occurredAt: number
  readonly reference: string
}
/** 风控事件展示记录，描述仅按数据文本展示。 */
export interface PaperRiskEvent {
  readonly id: PaperRecordId
  readonly severity: 'info' | 'warning' | 'critical'
  readonly symbol: string | null
  readonly condition: string
  readonly result: string
  readonly occurredAt: number
  readonly actor: PaperActor
}
/** 净值图的已提供观测点；value为账户结算币计价的权益金额。 */
export interface PaperEquityPoint {
  readonly time: number
  readonly value: number
}
/** 交易表现由快照提供；收益与各合约pnl均使用账户结算币，网页不负责账本计算。 */
export interface PaperStatistics {
  readonly netPnl: number
  readonly returnPercent: number
  readonly maxDrawdownPercent: number
  readonly winRatePercent: number
  readonly closedTrades: number
  readonly profitFactor: number | null
  readonly contracts: readonly {
    readonly symbol: string
    readonly pnl: number
    readonly trades: number
  }[]
}
/** 一个浏览器展示快照；空账户使用null与空数组。 */
export interface PaperSnapshot {
  readonly meta: PaperSnapshotMeta | null
  readonly account: PaperAccount | null
  readonly positions: readonly PaperPosition[]
  readonly orders: readonly PaperOrder[]
  readonly trades: readonly PaperTrade[]
  readonly closedTrades: readonly PaperClosedTrade[]
  readonly ledger: readonly PaperLedgerEntry[]
  readonly risk: readonly PaperRiskEvent[]
  readonly equity: readonly PaperEquityPoint[]
  readonly statistics: PaperStatistics | null
}
/** 服务提供的估值时刻、记录窗口与简化模拟规则；null元数据只用于首次读取前。 */
export interface PaperSnapshotMeta {
  readonly revision: number
  readonly asOf: number
  readonly pricingStatus: 'empty' | 'fresh' | 'stale'
  readonly historyLimit: number
  readonly historyTruncated: boolean
  readonly policy: {
    readonly makerFeeRate: number
    readonly takerFeeRate: number
    readonly maxLeverage: number
    readonly marginModel: 'simplified-cross'
    readonly fundingSettlement: false
    readonly liquidation: false
    readonly limitFillModel: 'sampled-crossing'
  }
}
/** 用户录入的账户基本信息草稿；保存不会创建账户或分配资金。 */
export interface PaperAccountDraft {
  readonly name: string
  readonly initialCapital: number
  readonly asset: 'USDT' | 'USDC'
}
