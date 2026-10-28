/** 将不可信HTTP JSON与查询参数解析为明确的模拟交易请求。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PaperCommand, PlaceOrderCommand, ClosePositionCommand, PaperRecordId, PaperRequestId,
  PaperRecordsQuery, PaperRecordKind, PaperActorId, PaperDecisionRoundId, PaperDecisionsQuery } from '@deepseek-ai/dsh-host-paper-trading/types'

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('模拟交易请求必须是JSON对象。')
  return value as Record<string, unknown>
}

function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('模拟交易请求包含不支持的字段。')
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) throw new Error('模拟交易编号须为1至128位字母、数字或._:-。')
  return value
}

function positive(value: unknown): string {
  if (typeof value !== 'string' || value.length > 80 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || !/[1-9]/.test(value)) {
    throw new Error('金额与数量须为大于0的普通十进制字符串，最多80个字符。')
  }
  return value
}

/**
 * 解析模拟交易命令，拒绝未知字段和操作主体覆盖。
 * @param input - HTTP解析出的JSON值。
 * @returns 保留十进制精度与幂等编号的命令。
 */
export function parsePaperCommand(input: unknown): PaperCommand {
  const value = object(input)
  const requestId = identifier(value.requestId) as PaperRequestId
  switch (value.operation) {
    case 'create-account': {
      keys(value, ['operation', 'requestId', 'name', 'initialCapital', 'asset'])
      if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.trim().length > 40) {
        throw new Error('账户名称须为1至40个字符。')
      }
      if (value.asset !== 'USDT' && value.asset !== 'USDC') throw new Error('模拟账户结算币须为USDT或USDC。')
      return { operation: value.operation, requestId, name: value.name.trim(),
        initialCapital: positive(value.initialCapital), asset: value.asset }
    }
    case 'place-order': {
      keys(value, ['operation', 'requestId', 'product', 'symbol', 'side', 'type', 'quantity', 'leverage', 'price'])
      if (value.product !== 'usdm') throw new Error('首版模拟交易仅支持USDⓈ-M永续合约。')
      if (typeof value.symbol !== 'string' || !/^[A-Z0-9_]{1,80}$/.test(value.symbol)) {
        throw new Error('合约代码须为1至80位大写字母、数字或下划线。')
      }
      if (value.side !== 'long' && value.side !== 'short') throw new Error('持仓方向须为long或short。')
      if (value.type !== 'market' && value.type !== 'limit') throw new Error('委托类型须为market或limit。')
      if (typeof value.leverage !== 'number' || !Number.isSafeInteger(value.leverage) || value.leverage < 1 || value.leverage > 125) {
        throw new Error('模拟杠杆须为1至125的整数，并受服务配置上限约束。')
      }
      const base: PlaceOrderCommand = { operation: value.operation, requestId, product: value.product, symbol: value.symbol,
        side: value.side, type: value.type, quantity: positive(value.quantity), leverage: value.leverage }
      if (value.type === 'limit') return { ...base, price: positive(value.price) }
      if (Object.hasOwn(value, 'price')) throw new Error('市价委托不能指定价格。')
      return base
    }
    case 'close-position': {
      keys(value, ['operation', 'requestId', 'positionId', 'quantity'])
      const base: ClosePositionCommand = { operation: value.operation, requestId,
        positionId: identifier(value.positionId) as PaperRecordId }
      return Object.hasOwn(value, 'quantity') ? { ...base, quantity: positive(value.quantity) } : base
    }
    case 'cancel-order':
      keys(value, ['operation', 'requestId', 'orderId'])
      return { operation: value.operation, requestId,
        orderId: identifier(value.orderId) as PaperRecordId }
    default:
      throw new Error('不支持此模拟交易操作。')
  }
}

/**
 * 解析完整模拟历史分页；页长显式提供且最多200条。
 * @param params - 请求URL的查询参数。
 * @returns 不包含未知或重复参数的分页请求。
 */
export function parsePaperRecordsQuery(params: URLSearchParams): PaperRecordsQuery {
  for (const key of params.keys()) {
    if (!['kind', 'cursor', 'limit'].includes(key) || params.getAll(key).length !== 1) throw new Error('模拟记录查询包含未知或重复参数。')
  }
  const kind = params.get('kind')
  if (kind === null || !['orders', 'trades', 'ledger', 'risk', 'equity'].includes(kind)) throw new Error('模拟记录类别无效。')
  const raw = params.get('limit')
  const limit = Number(raw)
  if (raw === null || !/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('模拟记录页长须为1至200的整数。')
  const query = { kind: kind as PaperRecordKind, limit }
  const cursor = params.get('cursor')
  return cursor === null ? query : { ...query, cursor: identifier(cursor) }
}

/**
 * 解析模拟决策分页与筛选；页长显式提供且最多200条。
 * @param params - 请求URL的查询参数。
 * @returns 不包含未知、重复或无效参数的决策查询。
 */
export function parsePaperDecisionsQuery(params: URLSearchParams): PaperDecisionsQuery {
  for (const key of params.keys()) {
    if (!['cursor', 'limit', 'symbol', 'actorId', 'roundId'].includes(key) || params.getAll(key).length !== 1) {
      throw new Error('模拟决策查询包含未知或重复参数。')
    }
  }
  const raw = params.get('limit')
  const limit = Number(raw)
  if (raw === null || !/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('模拟决策页长须为1至200的整数。')
  }
  const query: PaperDecisionsQuery = { limit }
  const cursor = params.get('cursor')
  if (cursor !== null) {
    if (!/^(?:0|[1-9]\d*)(?![\s\S])/.test(cursor) || !Number.isSafeInteger(Number(cursor))) {
      throw new Error('模拟决策游标须为非负十进制安全整数，不能包含前导零。')
    }
    query.cursor = cursor
  }
  const symbol = params.get('symbol')
  if (symbol !== null) {
    if (!/^[A-Z0-9_]{1,80}$/.test(symbol)) throw new Error('合约代码须为1至80位大写字母、数字或下划线。')
    query.symbol = symbol
  }
  const actorId = params.get('actorId')
  if (actorId !== null) query.actorId = identifier(actorId) as PaperActorId
  const roundId = params.get('roundId')
  if (roundId !== null) query.roundId = brandString<PaperDecisionRoundId>(identifier(roundId))
  return query
}
