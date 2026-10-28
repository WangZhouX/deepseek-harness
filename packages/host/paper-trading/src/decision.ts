/** 独立决策日志的请求校验、持久化解码及真实委托关联。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { publicOrder } from './projection.ts'
import type { EngineOrder } from './state.ts'
import type { PaperActor, PaperActorId, PaperDecision, PaperDecisionId, PaperDecisionRoundId, PaperDecisionsQuery,
  PaperOrder, PaperRecordId, PaperRequestId, RecordPaperDecision } from './types.ts'

/** 决策写入、关联委托及分页的可识别拒绝。 */
export class PaperDecisionError extends Error {
  /**
   * 创建消费端可映射的中文诊断。
   * @param code - 稳定的拒绝类别。
   * @param message - 可显示的原因。
   */
  constructor(readonly code: 'invalid-decision' | 'invalid-query' | 'order-not-found' | 'order-mismatch' | 'record-capacity', message: string) {
    super(message)
    this.name = 'PaperDecisionError'
  }
}

/** 决策独立持久化事实；委托由当前资金账本投影，不在日志中复制。 */
export interface StoredPaperDecision extends RecordPaperDecision { id: PaperDecisionId; occurredAt: number; actor: PaperActor }

const inputFields = ['requestId', 'roundId', 'symbol', 'action', 'status', 'summary', 'reasoning', 'dataAt', 'orderId'] as const
const identifierPattern = /^[A-Za-z0-9._:-]{1,128}(?![\s\S])/
const symbolPattern = /^[A-Z0-9_]{1,80}(?![\s\S])/

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('决策日志须为对象。')
  const source = value as Record<string, unknown>
  if (Object.keys(source).some(key => !allowed.includes(key))) throw new Error('决策日志包含未知字段。')
  return source
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !identifierPattern.test(value)) throw new Error(`${field}须为1至128位字母、数字或._:-。`)
  return value
}

function symbol(value: unknown): string {
  if (typeof value !== 'string' || !symbolPattern.test(value)) throw new Error('symbol须为1至80位大写字母、数字或下划线。')
  return value
}

function text(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${field}须有非空内容且最多${maximum}个字符。`)
  }
  return value
}

function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${field}须为非负安全整数。`)
  return value
}

function timestamp(value: unknown, field: string): number {
  const result = integer(value, field)
  if (result > 8640000000000000) throw new Error(`${field}超出有效Unix毫秒日期范围。`)
  return result
}

function choice<const T extends string>(value: unknown, field: string, choices: readonly T[]): T {
  for (const candidate of choices) if (value === candidate) return candidate
  throw new Error(`${field}无效。`)
}

function input(source: Record<string, unknown>): RecordPaperDecision {
  const status = choice(source.status, 'status', ['planned', 'executed', 'skipped', 'failed'])
  const hasOrder = Object.hasOwn(source, 'orderId')
  if ((status === 'executed') !== hasOrder) throw new Error('executed决策须提供orderId，其他状态不得提供orderId。')
  return {
    requestId: brandString<PaperRequestId>(identifier(source.requestId, 'requestId')),
    roundId: brandString<PaperDecisionRoundId>(identifier(source.roundId, 'roundId')), symbol: symbol(source.symbol),
    action: choice(source.action, 'action', ['hold', 'open-long', 'open-short', 'close', 'reduce', 'cancel']), status,
    summary: text(source.summary, 'summary', 500), reasoning: text(source.reasoning, 'reasoning', 4000),
    dataAt: timestamp(source.dataAt, 'dataAt'),
    ...(hasOrder ? { orderId: brandString<PaperRecordId>(identifier(source.orderId, 'orderId')) } : {}),
  }
}

/**
 * 在模型JSON和串行队列入口复制并验证完整决策请求。
 * @param value - 不可信或等待入队的请求。
 * @returns 不携带身份覆盖字段的独立请求。
 */
export function parseRecordPaperDecision(value: unknown): RecordPaperDecision {
  try { return input(record(value, inputFields)) } catch (error) {
    throw new PaperDecisionError('invalid-decision', (error as Error).message)
  }
}

/**
 * 验证并复制决策筛选及锚点游标。
 * @param value - 每页1至200条及可选筛选条件。
 * @returns 可直接用于数据库查询的分页。
 */
export function parsePaperDecisionsQuery(value: unknown): PaperDecisionsQuery {
  try {
    const source = record(value, ['limit', 'cursor', 'symbol', 'actorId', 'roundId'])
    const limit = integer(source.limit, 'limit')
    if (limit < 1 || limit > 200) throw new Error('决策日志页长须为1至200的整数。')
    const cursor = source.cursor
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^(?:0|[1-9]\d*)(?![\s\S])/.test(cursor)
      || !Number.isSafeInteger(Number(cursor)))) throw new Error('决策分页游标无效。')
    return { limit,
      ...(cursor === undefined ? {} : { cursor }),
      ...(source.symbol === undefined ? {} : { symbol: symbol(source.symbol) }),
      ...(source.actorId === undefined ? {} : { actorId: brandString<PaperActorId>(identifier(source.actorId, 'actorId')) }),
      ...(source.roundId === undefined ? {} : { roundId: brandString<PaperDecisionRoundId>(identifier(source.roundId, 'roundId')) }),
    }
  } catch (error) { throw new PaperDecisionError('invalid-query', (error as Error).message) }
}

function actor(value: unknown): PaperActor {
  const source = record(value, ['kind', 'name', 'id', 'agentId', 'sessionId', 'callId', 'rootCallId'])
  const optional: Pick<PaperActor, 'agentId' | 'sessionId' | 'callId' | 'rootCallId'> = {}
  for (const key of ['agentId', 'sessionId', 'callId', 'rootCallId'] as const) {
    if (Object.hasOwn(source, key)) optional[key] = text(source[key], `actor.${key}`, Number.MAX_SAFE_INTEGER)
  }
  return { kind: choice(source.kind, 'actor.kind', ['agent', 'human']),
    name: text(source.name, 'actor.name', Number.MAX_SAFE_INTEGER),
    id: brandString<PaperActorId>(text(source.id, 'actor.id', Number.MAX_SAFE_INTEGER)), ...optional }
}

/**
 * 严格解码独立决策事实，未知字段、伪造关联及不完整字段均拒绝。
 * @param value - 数据库JSON解析结果。
 * @returns 完整独立决策事实。
 */
export function parseStoredPaperDecision(value: unknown): StoredPaperDecision {
  const source = record(value, [...inputFields, 'id', 'occurredAt', 'actor'])
  return { ...input(source), id: brandString<PaperDecisionId>(identifier(source.id, 'id')),
    occurredAt: timestamp(source.occurredAt, 'occurredAt'), actor: actor(source.actor) }
}

/**
 * 固定字段顺序生成幂等内容；身份由表键保存，不接受模型覆盖。
 * @param value - 已验证的决策请求。
 * @returns 逐字段编码的请求文本。
 */
export function decisionInputText(value: RecordPaperDecision): string {
  return JSON.stringify([value.requestId, value.roundId, value.symbol, value.action, value.status,
    value.summary, value.reasoning, value.dataAt, value.orderId ?? null])
}

/**
 * 将执行决策关联到实际委托，并核验可信主体、合约和动作。
 * @param value - 已验证的请求或持久化事实。
 * @param owner - 决策的可信操作主体。
 * @param orders - 事务内的真实完整委托历史。
 * @returns 关联委托的当前公开状态；非执行决策返回null。
 */
export function decisionOrder(value: RecordPaperDecision, owner: PaperActor, orders: readonly EngineOrder[]): PaperOrder | null {
  if (value.status !== 'executed') return null
  const order = orders.find(candidate => candidate.id === value.orderId)
  if (order === undefined) throw new PaperDecisionError('order-not-found', '决策关联的模拟委托不存在。')
  const actionMatches = value.action === 'open-long' ? order.effect === 'open' && order.side === 'long'
    : value.action === 'open-short' ? order.effect === 'open' && order.side === 'short'
      : value.action === 'close' || value.action === 'reduce' ? order.effect === 'close'
        : value.action === 'cancel' && order.status === 'cancelled'
  if (order.actor.id !== owner.id || order.symbol !== value.symbol || !actionMatches) {
    throw new PaperDecisionError('order-mismatch', '决策关联委托的操作主体、合约或动作不匹配。')
  }
  return publicOrder(order)
}

/**
 * 将持久化决策与账本当前委托状态组合为公开结果。
 * @param value - 已解码的独立决策事实。
 * @param orders - 当前账本完整委托历史。
 * @returns 不冒领成交的公开决策。
 */
export function publicDecision(value: StoredPaperDecision, orders: readonly EngineOrder[]): PaperDecision {
  return { ...value, order: decisionOrder(value, value.actor, orders) }
}
