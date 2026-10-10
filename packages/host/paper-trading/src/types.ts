/** 模拟账本的公开请求与十进制响应；资金计算由服务完成。 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** 模拟账本记录编号。 */
export type PaperRecordId = Branded<'PaperRecordId'>
/** 调用方提供的幂等请求编号。 */
export type PaperRequestId = Branded<'PaperRequestId'>
/** 经过消费端认证的操作主体编号。 */
export type PaperActorId = Branded<'PaperActorId'>
/** 资金与数量使用普通十进制文本。 */
export type Decimal = string
/** 账户支持的结算币。 */
export type PaperAsset = 'USDT' | 'USDC'
/** 持仓方向。 */
export type PaperSide = 'long' | 'short'
/** 操作主体由工具或HTTP服务构造，不接受下单参数覆盖。 */
export interface PaperActor {
  kind: 'human' | 'agent'
  name: string
  id: PaperActorId
  agentId?: string
  sessionId?: string
  callId?: string
  rootCallId?: string
}
/** 创建共享模拟账户的请求。 */
export interface CreateAccountCommand {
  operation: 'create-account'
  requestId: PaperRequestId
  name: string
  initialCapital: Decimal
  asset: PaperAsset
}
/** 开仓或同向增加持仓的请求。 */
export interface PlaceOrderCommand {
  operation: 'place-order'
  requestId: PaperRequestId
  product: 'usdm'
  symbol: string
  side: PaperSide
  type: 'market' | 'limit'
  quantity: Decimal
  leverage: number
  price?: Decimal
}
/** 按市场深度减少持仓；省略数量表示全部平仓。 */
export interface ClosePositionCommand {
  operation: 'close-position'
  requestId: PaperRequestId
  positionId: PaperRecordId
  quantity?: Decimal
}
/** 撤销未成交的模拟限价委托。 */
export interface CancelOrderCommand {
  operation: 'cancel-order'
  requestId: PaperRequestId
  orderId: PaperRecordId
}
/** 所有写入共用同一幂等命令入口。 */
export type PaperCommand = CreateAccountCommand | PlaceOrderCommand | ClosePositionCommand | CancelOrderCommand
/** 已提交写入的简短回执。 */
export interface PaperReceipt {
  operation: PaperCommand['operation']
  requestId: PaperRequestId
  recordId: PaperRecordId
  revision: number
  status: 'created' | 'filled' | 'new' | 'cancelled'
  replayed: boolean
}
/** 模拟资金账户；balance为已结算余额，equity包括浮动盈亏。 */
export interface PaperAccount {
  name: string
  asset: PaperAsset
  initialCapital: Decimal
  balance: Decimal
  equity: Decimal
  available: Decimal
  margin: Decimal
  frozen: Decimal
  unrealizedPnl: Decimal
  realizedPnl: Decimal
  fees: Decimal
  funding: Decimal
}
/** 单方向模拟持仓。 */
export interface PaperPosition {
  id: PaperRecordId
  product: 'usdm'
  symbol: string
  side: PaperSide
  quantity: Decimal
  entryPrice: Decimal
  markPrice: Decimal
  unrealizedPnl: Decimal
  margin: Decimal
  leverage: number
  openedAt: number
  actor: PaperActor
  takeProfit: Decimal | null
  stopLoss: Decimal | null
  quantityAsset: string
  priceAsset: string
  marginAsset: string
  pnlAsset: string
}
/** 模拟委托及其最终状态。 */
export interface PaperOrder {
  id: PaperRecordId
  product: 'usdm'
  symbol: string
  side: PaperSide
  type: 'market' | 'limit'
  price: Decimal | null
  quantity: Decimal
  filled: Decimal
  quantityAsset: string
  status: 'new' | 'filled' | 'cancelled'
  createdAt: number
  actor: PaperActor
  priceAsset: string
  effect: 'open' | 'close'
}
/** 已成交记录，amount为结算币名义金额。 */
export interface PaperTrade {
  id: PaperRecordId
  orderId: PaperRecordId
  product: 'usdm'
  symbol: string
  side: PaperSide
  price: Decimal
  quantity: Decimal
  amount: Decimal
  fee: Decimal
  occurredAt: number
  actor: PaperActor
  quantityAsset: string
  priceAsset: string
  amountAsset: string
  feeAsset: string
  effect: 'open' | 'close'
}
/** 余额变动明细。 */
export interface PaperLedgerEntry {
  id: PaperRecordId
  type: 'initial' | 'realized' | 'fee'
  asset: string
  amount: Decimal
  balance: Decimal
  occurredAt: number
  reference: string
}
/** 模拟规则或资金风险提示。 */
export interface PaperRiskEvent {
  id: PaperRecordId
  severity: 'info' | 'warning' | 'critical'
  symbol: string | null
  condition: string
  result: string
  occurredAt: number
  actor: PaperActor
}
/** 按服务采样时刻记录的账户权益。 */
export interface PaperEquityPoint { time: number; value: Decimal }
/** 账户全历史统计，平仓记录用于胜率与盈亏比。 */
export interface PaperStatistics {
  netPnl: Decimal
  returnPercent: Decimal
  maxDrawdownPercent: Decimal
  winRatePercent: Decimal
  closedTrades: number
  profitFactor: Decimal | null
  contracts: readonly { symbol: string; pnl: Decimal; trades: number }[]
}
/** 可部署的简化模拟规则；费率为比例值，例如0.0005。 */
export interface EnginePolicy {
  /** 挂单模拟费率，使用比例值。 */
  makerFeeRate: Decimal
  /** 吃单模拟费率，使用比例值。 */
  takerFeeRate: Decimal
  /** 智能体每笔开仓可选的最大模拟杠杆。 */
  maxLeverage: number
  /** 持仓与待开仓委托涉及的不同合约数量上限。 */
  maxPositions: number
  /** 尚未成交的限价委托数量上限。 */
  maxOpenOrders: number
  /** 新增风险允许的历史记录容量；达到后仍可平仓和撤单。 */
  maxRecords: number
  /** 执行报价允许的最大年龄，单位毫秒。 */
  quoteMaxAgeMs: number
}
/** 页面和智能体共用的账本投影。 */
export interface PaperSnapshot {
  account: PaperAccount | null
  positions: readonly PaperPosition[]
  orders: readonly PaperOrder[]
  trades: readonly PaperTrade[]
  ledger: readonly PaperLedgerEntry[]
  risk: readonly PaperRiskEvent[]
  equity: readonly PaperEquityPoint[]
  statistics: PaperStatistics | null
  meta: {
    revision: number
    asOf: number
    pricingStatus: 'empty' | 'fresh' | 'stale'
    historyLimit: number
    historyTruncated: boolean
    policy: {
      makerFeeRate: Decimal
      takerFeeRate: Decimal
      maxLeverage: number
      marginModel: 'simplified-cross'
      fundingSettlement: false
      liquidation: false
      limitFillModel: 'sampled-crossing'
    }
  }
}
/** 历史分页支持的记录类别。 */
export type PaperRecordKind = 'orders' | 'trades' | 'ledger' | 'risk' | 'equity'
/** 完整历史的有界分页请求。 */
export interface PaperRecordsQuery { kind: PaperRecordKind; cursor?: string; limit: number }
/** 单类完整历史分页结果；cursor为空表示没有后续页。 */
export interface PaperRecordsPage {
  kind: PaperRecordKind
  records: readonly (PaperOrder | PaperTrade | PaperLedgerEntry | PaperRiskEvent | PaperEquityPoint)[]
  nextCursor: string | null
  revision: number
}
