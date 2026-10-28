/** 模拟账本 HTTP JSON 的严格校验；服务金额在展示前转换为有限数值。 */
import { paperDataText } from './locales/paper-data.ts'
import type { PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import type { PaperAccount, PaperActor, PaperClosedTrade, PaperEquityPoint, PaperLedgerEntry, PaperOrder, PaperPosition, PaperRecordId,
  PaperRiskEvent, PaperSnapshot, PaperSnapshotMeta, PaperStatistics, PaperTrade } from './paper-types.ts'

function invalid(): never { throw new Error(paperDataText.invalidResponse) }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function string(value: unknown): string { return typeof value === 'string' ? value : invalid() }
function nullableString(value: unknown): string | null { return value === null ? null : string(value) }
function number(value: unknown): number { return typeof value === 'number' && Number.isFinite(value) ? value : invalid() }
function integer(value: unknown, minimum: number): number {
  const parsed = number(value)
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : invalid()
}
function decimal(value: unknown): number {
  const source = string(value)
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(source)) return invalid()
  return number(Number(source))
}
function nullableDecimal(value: unknown): number | null { return value === null ? null : decimal(value) }
function boolean(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid() }
function disabled(value: unknown): false { return value === false ? false : invalid() }
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  const parsed = choices.find(entry => entry === value)
  return parsed === undefined ? invalid() : parsed
}
function array<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(parse) : invalid()
}
function actor(value: unknown): PaperActor {
  const row = record(value)
  return { kind: choice(row.kind, ['human', 'agent']), id: string(row.id) as PaperActorId, name: string(row.name),
    ...row.agentId === undefined ? {} : { agentId: string(row.agentId) },
    ...row.sessionId === undefined ? {} : { sessionId: string(row.sessionId) },
    ...row.callId === undefined ? {} : { callId: string(row.callId) },
    ...row.rootCallId === undefined ? {} : { rootCallId: string(row.rootCallId) } }
}
function account(value: unknown): PaperAccount | null {
  if (value === null) return null
  const row = record(value)
  return { name: string(row.name), asset: choice(row.asset, ['USDT', 'USDC']), initialCapital: decimal(row.initialCapital),
    balance: decimal(row.balance), equity: decimal(row.equity), available: decimal(row.available), margin: decimal(row.margin),
    frozen: decimal(row.frozen), unrealizedPnl: decimal(row.unrealizedPnl), realizedPnl: decimal(row.realizedPnl),
    fees: decimal(row.fees), funding: decimal(row.funding) }
}
function position(value: unknown): PaperPosition {
  const row = record(value)
  return { id: string(row.id) as PaperRecordId, product: choice(row.product, ['usdm']), symbol: string(row.symbol),
    side: choice(row.side, ['long', 'short']), quantity: decimal(row.quantity), entryPrice: decimal(row.entryPrice),
    markPrice: decimal(row.markPrice), unrealizedPnl: decimal(row.unrealizedPnl), margin: decimal(row.margin),
    leverage: integer(row.leverage, 1), openedAt: integer(row.openedAt, 0), actor: actor(row.actor),
    takeProfit: nullableDecimal(row.takeProfit), stopLoss: nullableDecimal(row.stopLoss), quantityAsset: string(row.quantityAsset),
    priceAsset: string(row.priceAsset), marginAsset: string(row.marginAsset), pnlAsset: string(row.pnlAsset) }
}
function order(value: unknown): PaperOrder {
  const row = record(value)
  choice(row.effect, ['open', 'close'])
  return { id: string(row.id) as PaperRecordId, product: choice(row.product, ['usdm']), symbol: string(row.symbol),
    side: choice(row.side, ['long', 'short']), type: choice(row.type, ['market', 'limit']), price: nullableDecimal(row.price),
    quantity: decimal(row.quantity), filled: decimal(row.filled), quantityAsset: string(row.quantityAsset),
    status: choice(row.status, ['new', 'filled', 'cancelled']), createdAt: integer(row.createdAt, 0), actor: actor(row.actor), priceAsset: string(row.priceAsset) }
}
function trade(value: unknown): PaperTrade {
  const row = record(value)
  choice(row.effect, ['open', 'close'])
  return { id: string(row.id) as PaperRecordId, orderId: string(row.orderId) as PaperRecordId,
    product: choice(row.product, ['usdm']), symbol: string(row.symbol), side: choice(row.side, ['long', 'short']),
    price: decimal(row.price), quantity: decimal(row.quantity), amount: decimal(row.amount), fee: decimal(row.fee),
    occurredAt: integer(row.occurredAt, 0), actor: actor(row.actor), quantityAsset: string(row.quantityAsset),
    priceAsset: string(row.priceAsset), amountAsset: string(row.amountAsset), feeAsset: string(row.feeAsset) }
}
function closedTrade(value: unknown): PaperClosedTrade {
  const row = record(value)
  return { id: string(row.id) as PaperRecordId, orderId: string(row.orderId) as PaperRecordId,
    product: choice(row.product, ['usdm']), symbol: string(row.symbol), side: choice(row.side, ['long', 'short']),
    quantity: decimal(row.quantity), entryPrice: decimal(row.entryPrice), exitPrice: decimal(row.exitPrice),
    amount: decimal(row.amount), fee: decimal(row.fee), realizedPnl: decimal(row.realizedPnl), netPnl: decimal(row.netPnl),
    openedAt: integer(row.openedAt, 0), closedAt: integer(row.closedAt, 0), actor: actor(row.actor),
    closeActor: actor(row.closeActor), actors: array(row.actors, actor), quantityAsset: string(row.quantityAsset),
    priceAsset: string(row.priceAsset), amountAsset: string(row.amountAsset), feeAsset: string(row.feeAsset),
    pnlAsset: string(row.pnlAsset) }
}
function ledgerEntry(value: unknown): PaperLedgerEntry {
  const row = record(value)
  return { id: string(row.id) as PaperRecordId, type: choice(row.type, ['initial', 'realized', 'fee']), asset: string(row.asset),
    amount: decimal(row.amount), balance: decimal(row.balance), occurredAt: integer(row.occurredAt, 0), reference: string(row.reference) }
}
function riskEvent(value: unknown): PaperRiskEvent {
  const row = record(value)
  return { id: string(row.id) as PaperRecordId, severity: choice(row.severity, ['info', 'warning', 'critical']),
    symbol: nullableString(row.symbol),
    condition: string(row.condition), result: string(row.result), occurredAt: integer(row.occurredAt, 0), actor: actor(row.actor) }
}
function equityPoint(value: unknown): PaperEquityPoint {
  const row = record(value)
  return { time: integer(row.time, 0), value: decimal(row.value) }
}
function contractStatistics(value: unknown): PaperStatistics['contracts'][number] {
  const row = record(value)
  return { symbol: string(row.symbol), pnl: decimal(row.pnl), trades: integer(row.trades, 0) }
}
function statistics(value: unknown): PaperStatistics | null {
  if (value === null) return null
  const row = record(value)
  return { netPnl: decimal(row.netPnl), returnPercent: decimal(row.returnPercent), maxDrawdownPercent: decimal(row.maxDrawdownPercent),
    winRatePercent: decimal(row.winRatePercent), closedTrades: integer(row.closedTrades, 0),
    profitFactor: nullableDecimal(row.profitFactor), contracts: array(row.contracts, contractStatistics) }
}
function meta(value: unknown): PaperSnapshotMeta {
  const row = record(value)
  const policy = record(row.policy)
  return { revision: integer(row.revision, 0), asOf: integer(row.asOf, 0), pricingStatus: choice(row.pricingStatus, ['empty', 'fresh', 'stale']),
    historyLimit: integer(row.historyLimit, 1), historyTruncated: boolean(row.historyTruncated), policy: {
      makerFeeRate: decimal(policy.makerFeeRate), takerFeeRate: decimal(policy.takerFeeRate), maxLeverage: integer(policy.maxLeverage, 1),
      marginModel: choice(policy.marginModel, ['simplified-cross']), fundingSettlement: disabled(policy.fundingSettlement),
      liquidation: disabled(policy.liquidation), limitFillModel: choice(policy.limitFillModel, ['sampled-crossing']),
    } }
}

/**
 * 校验共享模拟账本响应的全部展示字段与服务规则。
 * @param value - HTTP 解析所得 JSON。
 * @returns 金额已转换为有限数值、单位保持原值的展示快照。
 */
export function decodePaperSnapshot(value: unknown): PaperSnapshot {
  const row = record(value)
  return { account: account(row.account), positions: array(row.positions, position), orders: array(row.orders, order),
    trades: array(row.trades, trade), closedTrades: array(row.closedTrades, closedTrade), ledger: array(row.ledger, ledgerEntry),
    risk: array(row.risk, riskEvent),
    equity: array(row.equity, equityPoint), statistics: statistics(row.statistics), meta: meta(row.meta) }
}
