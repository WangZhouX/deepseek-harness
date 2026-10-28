/** 严格校验独立决策账本的HTTP响应及真实委托关联。 */
import { paperDecisionsText as text } from './locales/paper-decisions.ts'
import type { PaperActorId, PaperDecisionId, PaperDecisionRoundId, PaperRecordId, PaperRequestId } from '@deepseek-ai/dsh-host-paper-trading/types'
import type { PaperDecision, PaperDecisionActor, PaperDecisionOrder, PaperDecisionPage } from './paper-decision-types.ts'

function invalid(): never { throw new Error(text.invalidResponse) }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function string(value: unknown, maximum = 4000): string {
  return typeof value === 'string' && value.length <= maximum ? value : invalid()
}
function id(value: unknown): string { const parsed = string(value); return parsed.trim() === '' ? invalid() : parsed }
function time(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000 ? value : invalid()
}
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find(entry => entry === value) ?? invalid()
}
function decimal(value: unknown): string {
  const source = string(value)
  return /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(source) ? source : invalid()
}
function actor(value: unknown): PaperDecisionActor {
  const row = record(value)
  return { kind: choice(row.kind, ['human', 'agent']), id: id(row.id) as PaperActorId, name: id(row.name),
    ...row.agentId === undefined ? {} : { agentId: id(row.agentId) },
    ...row.sessionId === undefined ? {} : { sessionId: id(row.sessionId) },
    ...row.callId === undefined ? {} : { callId: id(row.callId) },
    ...row.rootCallId === undefined ? {} : { rootCallId: id(row.rootCallId) } }
}
function order(value: unknown): PaperDecisionOrder {
  const row = record(value)
  return { id: id(row.id) as PaperRecordId, product: choice(row.product, ['usdm']), symbol: id(row.symbol),
    side: choice(row.side, ['long', 'short']), type: choice(row.type, ['market', 'limit']),
    price: row.price === null ? null : decimal(row.price), quantity: decimal(row.quantity), filled: decimal(row.filled),
    quantityAsset: id(row.quantityAsset), status: choice(row.status, ['new', 'filled', 'cancelled']),
    createdAt: time(row.createdAt), actor: actor(row.actor), priceAsset: id(row.priceAsset), effect: choice(row.effect, ['open', 'close']) }
}
function decision(value: unknown): PaperDecision {
  const row = record(value)
  const status = choice(row.status, ['planned', 'executed', 'skipped', 'failed'])
  const source = actor(row.actor)
  const symbol = id(row.symbol)
  const orderId = row.orderId === undefined ? undefined : id(row.orderId) as PaperRecordId
  const linked = row.order === null ? null : order(row.order)
  if (status === 'executed') {
    if (linked === null || orderId !== linked.id || linked.symbol !== symbol || linked.actor.id !== source.id) return invalid()
  } else if (linked !== null || orderId !== undefined) return invalid()
  return { id: id(row.id) as PaperDecisionId, requestId: id(row.requestId) as PaperRequestId,
    roundId: id(row.roundId) as PaperDecisionRoundId, symbol,
    action: choice(row.action, ['hold', 'open-long', 'open-short', 'close', 'reduce', 'cancel']), status,
    summary: string(row.summary, 500), reasoning: string(row.reasoning, 4000), dataAt: time(row.dataAt),
    occurredAt: time(row.occurredAt), actor: source, ...orderId === undefined ? {} : { orderId }, order: linked }
}

/**
 * 校验决策游标页；执行成功只有绑定同来源真实委托时才接受。
 * @param value - 同源HTTP返回的JSON。
 * @returns 保留十进制数量和来源编号的决策页。
 */
export function decodePaperDecisions(value: unknown): PaperDecisionPage {
  const row = record(value)
  if (!Array.isArray(row.records) || row.records.length > 50) return invalid()
  return { records: row.records.map(decision), nextCursor: row.nextCursor === null ? null : id(row.nextCursor) }
}
