/** 严格重建模拟账本的持久化 JSON。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import Big from 'big.js'
import type { EngineAccount, EngineOrder, EnginePosition, EngineState, EngineTrade } from './state.ts'
import type {
  PaperActor, PaperActorId, PaperEquityPoint, PaperLedgerEntry, PaperPosition, PaperReceipt, PaperRecordId, PaperRequestId, PaperRiskEvent,
} from './types.ts'

function invalid(field: string): never {
  throw new Error(`持久化账本字段 ${field} 无效`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, field: string, fields: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) invalid(field)
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) invalid(`${field}.${key}`)
  }
  return value
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) invalid(field)
  return value
}

function integer(value: unknown, field: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) invalid(field)
  return value
}

function choice<const T extends string>(value: unknown, field: string, values: readonly T[]): T {
  for (const candidate of values) {
    if (value === candidate) return candidate
  }
  return invalid(field)
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field)
  return value
}

function decimal(value: unknown, field: string, sign: 'signed' | 'nonnegative' | 'positive'): string {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) invalid(field)
  const amount = new Big(value)
  if (sign === 'nonnegative' && amount.lt(0)) invalid(field)
  if (sign === 'positive' && amount.lte(0)) invalid(field)
  return value
}

function nullablePrice(value: unknown, field: string): string | null {
  return value === null ? null : decimal(value, field, 'positive')
}

function array<T>(value: unknown, field: string, parse: (entry: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) invalid(field)
  return value.map((entry: unknown, index) => parse(entry, `${field}[${index}]`))
}

function actor(value: unknown, field: string): PaperActor {
  const source = record(value, field, ['kind', 'name', 'id', 'agentId', 'sessionId', 'callId', 'rootCallId'])
  return {
    kind: choice(source.kind, `${field}.kind`, ['human', 'agent']),
    name: text(source.name, `${field}.name`),
    id: brandString<PaperActorId>(text(source.id, `${field}.id`)),
    ...(Object.hasOwn(source, 'agentId') ? { agentId: text(source.agentId, `${field}.agentId`) } : {}),
    ...(Object.hasOwn(source, 'sessionId') ? { sessionId: text(source.sessionId, `${field}.sessionId`) } : {}),
    ...(Object.hasOwn(source, 'callId') ? { callId: text(source.callId, `${field}.callId`) } : {}),
    ...(Object.hasOwn(source, 'rootCallId') ? { rootCallId: text(source.rootCallId, `${field}.rootCallId`) } : {}),
  }
}

function account(value: unknown, field: string): EngineAccount | null {
  if (value === null) return null
  const source = record(value, field, ['id', 'name', 'asset', 'initialCapital', 'balance', 'createdAt'])
  return {
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)),
    name: text(source.name, `${field}.name`),
    asset: choice(source.asset, `${field}.asset`, ['USDT', 'USDC']),
    initialCapital: decimal(source.initialCapital, `${field}.initialCapital`, 'positive'),
    balance: decimal(source.balance, `${field}.balance`, 'signed'),
    createdAt: integer(source.createdAt, `${field}.createdAt`),
  }
}

function instrument(source: Record<string, unknown>, field: string): Pick<PaperPosition, 'product' | 'symbol' | 'side' | 'quantityAsset' | 'priceAsset'> {
  return {
    product: choice(source.product, `${field}.product`, ['usdm']),
    symbol: text(source.symbol, `${field}.symbol`),
    side: choice(source.side, `${field}.side`, ['long', 'short']),
    quantityAsset: text(source.quantityAsset, `${field}.quantityAsset`),
    priceAsset: text(source.priceAsset, `${field}.priceAsset`),
  }
}

function position(value: unknown, field: string): EnginePosition {
  const source = record(value, field, [
    'id', 'product', 'symbol', 'side', 'quantity', 'entryPrice', 'markPrice', 'unrealizedPnl', 'margin', 'leverage',
    'openedAt', 'actor', 'takeProfit', 'stopLoss', 'quantityAsset', 'priceAsset', 'marginAsset', 'pnlAsset',
    'entryNotional', 'entryFees', 'markObservedAt',
  ])
  return {
    ...instrument(source, field),
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)),
    quantity: decimal(source.quantity, `${field}.quantity`, 'positive'),
    entryPrice: decimal(source.entryPrice, `${field}.entryPrice`, 'positive'),
    markPrice: decimal(source.markPrice, `${field}.markPrice`, 'positive'),
    unrealizedPnl: decimal(source.unrealizedPnl, `${field}.unrealizedPnl`, 'signed'),
    margin: decimal(source.margin, `${field}.margin`, 'nonnegative'),
    leverage: integer(source.leverage, `${field}.leverage`, 1),
    openedAt: integer(source.openedAt, `${field}.openedAt`),
    actor: actor(source.actor, `${field}.actor`),
    takeProfit: nullablePrice(source.takeProfit, `${field}.takeProfit`),
    stopLoss: nullablePrice(source.stopLoss, `${field}.stopLoss`),
    marginAsset: text(source.marginAsset, `${field}.marginAsset`),
    pnlAsset: text(source.pnlAsset, `${field}.pnlAsset`),
    entryNotional: decimal(source.entryNotional, `${field}.entryNotional`, 'positive'),
    entryFees: decimal(source.entryFees, `${field}.entryFees`, 'nonnegative'),
    markObservedAt: integer(source.markObservedAt, `${field}.markObservedAt`),
  }
}

function order(value: unknown, field: string): EngineOrder {
  const source = record(value, field, [
    'id', 'product', 'symbol', 'side', 'type', 'price', 'quantity', 'filled', 'quantityAsset', 'status',
    'createdAt', 'actor', 'priceAsset', 'effect', 'leverage', 'reservedMargin', 'reservedFee',
  ])
  const type = choice(source.type, `${field}.type`, ['market', 'limit'])
  const price = nullablePrice(source.price, `${field}.price`)
  if ((type === 'limit') !== (price !== null)) invalid(`${field}.price`)
  const quantity = decimal(source.quantity, `${field}.quantity`, 'positive')
  const filled = decimal(source.filled, `${field}.filled`, 'nonnegative')
  const status = choice(source.status, `${field}.status`, ['new', 'filled', 'cancelled'])
  if (new Big(filled).gt(quantity)) invalid(`${field}.filled`)
  if (status === 'filled' && !new Big(filled).eq(quantity)) invalid(`${field}.filled`)
  return {
    ...instrument(source, field),
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)),
    type, price, quantity, filled, status,
    createdAt: integer(source.createdAt, `${field}.createdAt`),
    actor: actor(source.actor, `${field}.actor`),
    effect: choice(source.effect, `${field}.effect`, ['open', 'close']),
    leverage: integer(source.leverage, `${field}.leverage`, 1),
    reservedMargin: decimal(source.reservedMargin, `${field}.reservedMargin`, 'nonnegative'),
    reservedFee: decimal(source.reservedFee, `${field}.reservedFee`, 'nonnegative'),
  }
}

function trade(value: unknown, field: string): EngineTrade {
  const source = record(value, field, [
    'id', 'orderId', 'product', 'symbol', 'side', 'price', 'quantity', 'amount', 'fee', 'occurredAt', 'actor',
    'quantityAsset', 'priceAsset', 'amountAsset', 'feeAsset', 'effect', 'realizedPnl', 'entryFee',
  ])
  return {
    ...instrument(source, field),
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)),
    orderId: brandString<PaperRecordId>(text(source.orderId, `${field}.orderId`)),
    price: decimal(source.price, `${field}.price`, 'positive'),
    quantity: decimal(source.quantity, `${field}.quantity`, 'positive'),
    amount: decimal(source.amount, `${field}.amount`, 'positive'),
    fee: decimal(source.fee, `${field}.fee`, 'nonnegative'),
    occurredAt: integer(source.occurredAt, `${field}.occurredAt`),
    actor: actor(source.actor, `${field}.actor`),
    amountAsset: text(source.amountAsset, `${field}.amountAsset`),
    feeAsset: text(source.feeAsset, `${field}.feeAsset`),
    effect: choice(source.effect, `${field}.effect`, ['open', 'close']),
    realizedPnl: source.realizedPnl === null ? null : decimal(source.realizedPnl, `${field}.realizedPnl`, 'signed'),
    entryFee: source.entryFee === null ? null : decimal(source.entryFee, `${field}.entryFee`, 'nonnegative'),
  }
}

function ledger(value: unknown, field: string): PaperLedgerEntry {
  const source = record(value, field, ['id', 'type', 'asset', 'amount', 'balance', 'occurredAt', 'reference'])
  const type = choice(source.type, `${field}.type`, ['initial', 'realized', 'fee'])
  const amount = decimal(source.amount, `${field}.amount`, 'signed')
  if (type === 'initial' && new Big(amount).lte(0)) invalid(`${field}.amount`)
  if (type === 'fee' && new Big(amount).gt(0)) invalid(`${field}.amount`)
  return {
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)), type,
    asset: text(source.asset, `${field}.asset`), amount,
    balance: decimal(source.balance, `${field}.balance`, 'signed'),
    occurredAt: integer(source.occurredAt, `${field}.occurredAt`),
    reference: text(source.reference, `${field}.reference`),
  }
}

function risk(value: unknown, field: string): PaperRiskEvent {
  const source = record(value, field, ['id', 'severity', 'symbol', 'condition', 'result', 'occurredAt', 'actor'])
  return {
    id: brandString<PaperRecordId>(text(source.id, `${field}.id`)),
    severity: choice(source.severity, `${field}.severity`, ['info', 'warning', 'critical']),
    symbol: source.symbol === null ? null : text(source.symbol, `${field}.symbol`),
    condition: text(source.condition, `${field}.condition`),
    result: text(source.result, `${field}.result`),
    occurredAt: integer(source.occurredAt, `${field}.occurredAt`),
    actor: actor(source.actor, `${field}.actor`),
  }
}

function equity(value: unknown, field: string): PaperEquityPoint {
  const source = record(value, field, ['time', 'value'])
  return { time: integer(source.time, `${field}.time`), value: decimal(source.value, `${field}.value`, 'signed') }
}

/**
 * 解码版本1的完整共享账本；未知版本及损坏字段均拒绝加载。
 * @param value - 数据库 JSON 解析结果。
 * @returns 重新构造且保留十进制文本精度的账本。
 */
export function parsePaperState(value: unknown): EngineState {
  const source = record(value, 'state', [
    'version', 'revision', 'sequence', 'updatedAt', 'account', 'positions', 'orders', 'trades', 'ledger', 'risk', 'equity',
    'peakEquity', 'maxDrawdownPercent', 'equityTruncated',
  ])
  if (source.version !== 1) invalid('state.version')
  return {
    version: 1,
    revision: integer(source.revision, 'state.revision'),
    sequence: integer(source.sequence, 'state.sequence'),
    updatedAt: integer(source.updatedAt, 'state.updatedAt'),
    peakEquity: decimal(source.peakEquity, 'state.peakEquity', 'nonnegative'),
    maxDrawdownPercent: decimal(source.maxDrawdownPercent, 'state.maxDrawdownPercent', 'nonnegative'),
    equityTruncated: boolean(source.equityTruncated, 'state.equityTruncated'),
    account: account(source.account, 'state.account'),
    positions: array(source.positions, 'state.positions', position),
    orders: array(source.orders, 'state.orders', order),
    trades: array(source.trades, 'state.trades', trade),
    ledger: array(source.ledger, 'state.ledger', ledger),
    risk: array(source.risk, 'state.risk', risk),
    equity: array(source.equity, 'state.equity', equity),
  }
}

/**
 * 解码数据库中的已提交回执。
 * @param value - 数据库 JSON 解析结果。
 * @returns 重新构造的回执。
 */
export function parsePaperReceipt(value: unknown): PaperReceipt {
  const source = record(value, 'receipt', ['operation', 'requestId', 'recordId', 'revision', 'status', 'replayed'])
  const operation = choice(source.operation, 'receipt.operation', ['create-account', 'place-order', 'close-position', 'cancel-order'])
  const status = choice(source.status, 'receipt.status', ['created', 'filled', 'new', 'cancelled'])
  const statuses: Record<PaperReceipt['operation'], readonly PaperReceipt['status'][]> = {
    'create-account': ['created'],
    'place-order': ['filled', 'new'],
    'close-position': ['filled'],
    'cancel-order': ['cancelled'],
  }
  if (!statuses[operation].includes(status)) invalid('receipt.status')
  return {
    operation,
    requestId: brandString<PaperRequestId>(text(source.requestId, 'receipt.requestId')),
    recordId: brandString<PaperRecordId>(text(source.recordId, 'receipt.recordId')),
    revision: integer(source.revision, 'receipt.revision', 1),
    status,
    replayed: boolean(source.replayed, 'receipt.replayed'),
  }
}
