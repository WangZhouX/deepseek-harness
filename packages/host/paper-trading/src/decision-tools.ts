/** 决策日志工具记录共享模拟账户的每轮判断，身份取自真实工具调用。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, type InferValue, type ParameterSchemaSpec, type ToolExecution, type ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import { PAPER_RECORDS_PAGE_LIMIT } from './index.ts'
import type { PaperActor, PaperActorId, PaperDecisionRoundId, PaperRecordId, PaperRequestId } from './types.ts'

const TEXT = { type: 'string', required: true } as const
const INTEGER = { type: 'integer', required: true } as const
const IDENTIFIER = { ...TEXT, description: '1至128位ASCII字母、数字或._:-。' } as const
const SYMBOL = { ...TEXT, description: '1至80位大写字母、数字或下划线的完整合约代码，例如BTCUSDT。' } as const
const ACTION = { ...TEXT, enum: ['hold', 'open-long', 'open-short', 'close', 'reduce', 'cancel'] } as const
const STATUS = { ...TEXT, enum: ['planned', 'executed', 'skipped', 'failed'] } as const
const DECIMAL = { ...TEXT, description: '普通十进制字符串，保留原始精度。' } as const
const MAX_TIMESTAMP = 8_640_000_000_000_000

function objectSchema<const P extends ParameterSchemaSpec>(properties: P) {
  return { type: 'object', additionalProperties: false, properties } as const
}

const ACTOR = objectSchema({
  kind: { ...TEXT, enum: ['human', 'agent'] }, id: TEXT, name: TEXT,
  agentId: { type: 'string' }, sessionId: { type: 'string' }, callId: { type: 'string' }, rootCallId: { type: 'string' },
})
const ORDER = objectSchema({
  id: TEXT, product: { ...TEXT, const: 'usdm' }, symbol: TEXT, side: { ...TEXT, enum: ['long', 'short'] },
  type: { ...TEXT, enum: ['market', 'limit'] }, price: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
  quantity: DECIMAL, filled: DECIMAL, quantityAsset: TEXT, status: { ...TEXT, enum: ['new', 'filled', 'cancelled'] },
  createdAt: INTEGER, actor: { ...ACTOR, required: true }, priceAsset: TEXT, effect: { ...TEXT, enum: ['open', 'close'] },
})

/** 决策公开字段及查询时关联的真实订单，不包含引擎私有数据。 */
export const DECISION_SCHEMA = objectSchema({
  id: TEXT, requestId: TEXT, roundId: TEXT, symbol: TEXT, action: ACTION, status: STATUS,
  summary: TEXT, reasoning: TEXT, dataAt: INTEGER, orderId: { type: 'string' }, occurredAt: INTEGER,
  actor: { ...ACTOR, required: true }, order: { oneOf: [ORDER, { type: 'null' }], required: true },
})
const RECEIPT = objectSchema({ decision: { ...DECISION_SCHEMA, required: true }, replayed: { type: 'boolean', required: true } })
/** 决策查询输出完整记录与后续游标。 */
export const DECISIONS_SCHEMA = objectSchema({
  records: { type: 'array', required: true, items: DECISION_SCHEMA },
  nextCursor: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
})

function output<const O extends ValueSchemaSpec>(schema: O) {
  return { schema, render: (_args: unknown, value: InferValue<O>) => [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

function exactArguments(args: object, names: readonly string[]): void {
  const unknown = Object.keys(args).find(key => !names.includes(key))
  if (unknown !== undefined) throw new Error(`模拟交易工具不支持参数：${unknown}。`)
}

function identifier(value: string, name: string): void {
  if (!/^[A-Za-z0-9._:-]{1,128}(?![\s\S])/.test(value)) throw new Error(`${name}必须为1至128位ASCII字母、数字或._:-。`)
}

function symbol(value: string): void {
  if (!/^[A-Z0-9_]{1,80}(?![\s\S])/.test(value)) throw new Error('symbol必须为1至80位大写字母、数字或下划线。')
}

function boundedText(value: string, name: string, limit: number): void {
  if (value.trim().length === 0 || value.length > limit) throw new Error(`${name}必须包含非空白内容，且不得超过${limit}字符。`)
}

/** 与共享交易工具一致：仅接受当前注册的同一个Agent对象。 */
function actorFor(ctx: Context, exec: ToolExecution): PaperActor {
  const agent = exec.agent
  if (agent === undefined || ctx.agents.get(agent.id) !== agent) throw new Error('模拟交易工具需要当前已注册的真实智能体。')
  return {
    kind: 'agent', id: brandString<PaperActorId>(`agent:${agent.id}`), name: agent.id,
    agentId: agent.id, sessionId: agent.session.id, callId: exec.callId, rootCallId: exec.rootCallId,
  }
}

/**
 * 注册每轮模拟交易决策的写入和分页查询工具，注册随所属插件卸载。
 * @param ctx - 已注入工具、智能体注册表和共享模拟账本的上下文。
 */
export function registerDecisionTools(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'paper_decision',
    description: '记录本轮模拟交易判断，包括观望、开仓、平仓、减仓或撤单的摘要、分析原因及行情时间；记录决策不会提交订单。每轮使用roundId关联判断，summary为1至500字符，reasoning为1至4000字符，两者必须含非空白内容。dataAt为所依据行情的毫秒时间。仅executed状态提供orderId，关联当前智能体实际提交的委托；executed表示委托已提交，是否成交以order.status为准。相同requestId与相同内容重试返回原记录，修改内容必须更换requestId。操作主体由当前智能体自动提供。',
    parameters: {
      requestId: { ...IDENTIFIER, description: '唯一幂等编号，1至128位ASCII字母、数字或._:-；同一决策重试保留原值。' },
      roundId: { ...IDENTIFIER, description: '本轮判断编号，1至128位ASCII字母、数字或._:-；同轮多个合约可共用。' },
      symbol: SYMBOL, action: ACTION, status: STATUS,
      summary: { ...TEXT, description: '1至500字符的判断摘要，必须包含非空白内容，保留原始文本。' },
      reasoning: { ...TEXT, description: '1至4000字符的分析原因，必须包含非空白内容，保留原始文本。' },
      dataAt: { ...INTEGER, description: `所依据行情的Unix毫秒时间，0至${MAX_TIMESTAMP}的整数。` },
      orderId: { type: 'string', description: '可选的真实模拟委托编号，1至128位ASCII字母、数字或._:-。' },
    }, output: output(RECEIPT),
    execute(args, exec) {
      exactArguments(args, ['requestId', 'roundId', 'symbol', 'action', 'status', 'summary', 'reasoning', 'dataAt', 'orderId'])
      identifier(args.requestId, 'requestId')
      identifier(args.roundId, 'roundId')
      symbol(args.symbol)
      boundedText(args.summary, 'summary', 500)
      boundedText(args.reasoning, 'reasoning', 4000)
      if (!Number.isSafeInteger(args.dataAt) || args.dataAt < 0 || args.dataAt > MAX_TIMESTAMP) {
        throw new Error(`dataAt必须为0至${MAX_TIMESTAMP}的整数。`)
      }
      if (args.orderId !== undefined) identifier(args.orderId, 'orderId')
      const { orderId, ...decision } = args
      return ctx.paperTrading.recordDecision({ ...decision,
        requestId: brandString<PaperRequestId>(args.requestId), roundId: brandString<PaperDecisionRoundId>(args.roundId),
        ...(orderId === undefined ? {} : { orderId: brandString<PaperRecordId>(orderId) }),
      }, actorFor(ctx, exec), exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '记录模拟交易决策', kind: 'other', rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_decisions',
    description: `分页读取共享模拟账户的持久化决策，支持按symbol、actorId和roundId筛选；省略筛选时返回所有智能体的记录。limit为1至${PAPER_RECORDS_PAGE_LIMIT}的整数；下一页使用nextCursor，null表示结束。order是当前账本中关联的真实委托，无关联时为null；金额和数量保留十进制字符串。`,
    parameters: {
      limit: { ...INTEGER, description: `本页最多返回的记录数，1至${PAPER_RECORDS_PAGE_LIMIT}。` },
      cursor: { type: 'string', description: '上一页返回的nextCursor；第一页省略。' },
      symbol: { type: 'string', description: SYMBOL.description }, actorId: { type: 'string', description: IDENTIFIER.description },
      roundId: { type: 'string', description: IDENTIFIER.description },
    }, output: output(DECISIONS_SCHEMA),
    async execute(args, exec) {
      exactArguments(args, ['limit', 'cursor', 'symbol', 'actorId', 'roundId'])
      if (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > PAPER_RECORDS_PAGE_LIMIT) {
        throw new Error(`limit必须为1至${PAPER_RECORDS_PAGE_LIMIT}的整数。`)
      }
      if (args.cursor !== undefined && (!/^(?:0|[1-9]\d*)(?![\s\S])/.test(args.cursor) || !Number.isSafeInteger(Number(args.cursor)))) {
        throw new Error('决策分页cursor必须使用上一页返回的有效游标。')
      }
      if (args.symbol !== undefined) symbol(args.symbol)
      if (args.actorId !== undefined) identifier(args.actorId, 'actorId')
      if (args.roundId !== undefined) identifier(args.roundId, 'roundId')
      actorFor(ctx, exec)
      const { actorId, roundId, ...query } = args
      const value = await ctx.paperTrading.decisions({ ...query,
        ...(actorId === undefined ? {} : { actorId: brandString<PaperActorId>(actorId) }),
        ...(roundId === undefined ? {} : { roundId: brandString<PaperDecisionRoundId>(roundId) }),
      })
      return { records: [...value.records], nextCursor: value.nextCursor }
    },
    presentCall: args => ({ card: 'generic', title: '读取模拟交易决策', kind: 'read', rawInput: args }),
  }))
}
