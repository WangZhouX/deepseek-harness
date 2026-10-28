/** 决策日志工具通过真实工具运行时校验身份、参数、输出及卸载。 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDecisionTools } from '../src/decision-tools.ts'
import type {
  PaperActor, PaperActorId, PaperDecision, PaperDecisionId, PaperDecisionRoundId, PaperDecisionsPage, PaperDecisionsQuery,
  PaperOrder, PaperRecordId, PaperRequestId, RecordPaperDecision,
} from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const input: RecordPaperDecision = {
  requestId: brandString<PaperRequestId>('decision-1'), roundId: brandString<PaperDecisionRoundId>('round-1'),
  symbol: 'BTCUSDT', action: 'hold', status: 'skipped',
  summary: '保持观望', reasoning: '买卖信号尚未一致。\n等待下一轮公开行情。', dataAt: 1000,
}

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const actor: PaperActor = { kind: 'agent', id: brandString<PaperActorId>('agent:real-agent'), name: 'real-agent',
    agentId: 'real-agent', sessionId: 'real-agent', callId: 'call-1', rootCallId: 'root-1' }
  const decision: PaperDecision = { ...input, id: brandString<PaperDecisionId>('decision-record-1'), occurredAt: 2000, actor, order: null }
  const recordDecision = vi.fn(async (_input: RecordPaperDecision, _actor: PaperActor, _signal: AbortSignal) => ({
    decision, replayed: false,
  }))
  const decisions = vi.fn(async (_query: PaperDecisionsQuery): Promise<PaperDecisionsPage> => ({
    records: [decision], nextCursor: null,
  }))
  ctx.provide('paperTrading', { recordDecision, decisions })
  const fiber = await ctx.plugin({ name: 'decision-tools-fixture', inject: ['tools', 'agents', 'paperTrading'], apply: registerDecisionTools })
  const session = Session.create(SessionId('real-agent'))
  const agent: Agent = { id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal) }
  const unregister = ctx.agents.register(agent)
  const signal = new AbortController().signal
  const call = (name: string, args: unknown, caller: Agent | null = agent) => ctx.tools.execute({
    name, arguments: args, callId: ToolCallId('call-1'), rootCallId: ToolCallId('root-1'), signal,
    ...caller === null ? {} : { agent: caller },
  })
  return { ctx, fiber, agent, actor, signal, call, unregister, recordDecision, decisions, decision }
}

describe('模拟交易决策日志工具', () => {
  it('注册写入与查询工具，并随插件卸载移除', async () => {
    const { ctx, fiber } = await setup()
    expect(ctx.tools.schemas().map(schema => schema.name).sort()).toEqual(['paper_decision', 'paper_decisions'])
    await fiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
  })

  it('以真实运行时身份记录观望原因，保留原始文本及取消信号', async () => {
    const { call, recordDecision, actor, signal, decision } = await setup()
    const result = await call('paper_decision', input)
    expect(result.isError).toBe(false)
    expect(recordDecision).toHaveBeenCalledExactlyOnceWith(input, actor, signal)
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ decision, replayed: false }) }])
    if (result.isError) throw new Error('决策日志写入失败。')
    expect(result.value).toEqual({ decision, replayed: false })
  })

  it('输出关联订单的十进制文本，并保留幂等重放标志', async () => {
    const { call, recordDecision, decision, actor } = await setup()
    const order: PaperOrder = {
      id: brandString<PaperRecordId>('order-1'), product: 'usdm', symbol: 'BTCUSDT', side: 'long', type: 'market',
      price: '100.00000000000000000001', quantity: '0.123456789123456789', filled: '0.123456789123456789',
      quantityAsset: 'BTC', status: 'filled', createdAt: 1500, actor, priceAsset: 'USDT', effect: 'open',
    }
    const executed = { ...decision, action: 'open-long' as const, status: 'executed' as const, orderId: order.id, order }
    recordDecision.mockResolvedValueOnce({ decision: executed, replayed: true })
    const result = await call('paper_decision', { ...input, action: 'open-long', status: 'executed', orderId: order.id })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('关联订单决策读取失败。')
    expect(result.value).toEqual({ decision: executed, replayed: true })
    expect(recordDecision.mock.calls[0]?.[0]).toMatchObject({ orderId: 'order-1' })
  })

  it('完整传递合约、主体、轮次与游标筛选，保留下一页游标', async () => {
    const { call, decisions, decision } = await setup()
    decisions.mockResolvedValueOnce({ records: [decision], nextCursor: '1' })
    const query = { limit: 1, cursor: '0', symbol: 'BTCUSDT', actorId: 'agent:real-agent', roundId: 'round-1' }
    const result = await call('paper_decisions', query)
    expect(result.isError).toBe(false)
    expect(decisions).toHaveBeenCalledExactlyOnceWith(query)
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ records: [decision], nextCursor: '1' }) }])
    expect((await call('paper_decisions', { limit: 200, cursor: '9007199254740991' })).isError).toBe(false)
    expect(decisions).toHaveBeenLastCalledWith({ limit: 200, cursor: '9007199254740991' })
  })

  it.each(['paper_decision', 'paper_decisions'])('%s拒绝缺失、伪造及已卸载的智能体身份', async (name) => {
    const { call, agent, unregister, recordDecision, decisions } = await setup()
    const args = name === 'paper_decision' ? input : { limit: 1 }
    for (const caller of [null, { ...agent }]) {
      const result = await call(name, args, caller)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('当前已注册的真实智能体')
    }
    await unregister()
    expect((await call(name, args, agent)).isError).toBe(true)
    expect(recordDecision).not.toHaveBeenCalled()
    expect(decisions).not.toHaveBeenCalled()
  })

  it.each([
    ['paper_decision', { ...input, actor: { kind: 'human' } }],
    ['paper_decision', { ...input, agentId: 'forged' }],
    ['paper_decision', { ...input, sessionId: 'forged' }],
    ['paper_decisions', { limit: 1, actor: {} }],
    ['paper_decisions', { limit: 1, source: 'human' }],
  ])('%s拒绝未声明的身份或额外字段', async (name, args) => {
    const { call, recordDecision, decisions } = await setup()
    const result = await call(name, args)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('不支持参数')
    expect(recordDecision).not.toHaveBeenCalled()
    expect(decisions).not.toHaveBeenCalled()
  })

  it.each([
    { ...input, requestId: '' }, { ...input, requestId: '中文' }, { ...input, requestId: 'x'.repeat(129) },
    { ...input, requestId: 'request\n' }, { ...input, roundId: 'bad round' }, { ...input, roundId: 'round\n' },
    { ...input, symbol: 'btcusdt' }, { ...input, symbol: 'X'.repeat(81) }, { ...input, symbol: 'BTCUSDT\n' },
    { ...input, orderId: 'bad id' }, { ...input, orderId: 'order\n' }, { ...input, action: 'buy' },
    { ...input, status: 'done' }, { ...input, dataAt: -1 }, { ...input, dataAt: 1.5 },
    { ...input, dataAt: 9007199254740992 }, { ...input, dataAt: 8640000000000001 }, { ...input, dataAt: '1000' },
    { ...input, summary: '' }, { ...input, summary: ' \n' }, { ...input, summary: '界'.repeat(501) },
    { ...input, reasoning: '' }, { ...input, reasoning: '\t' }, { ...input, reasoning: '界'.repeat(4001) },
    { ...input, summary: 1 }, { ...input, reasoning: null },
  ])('写入前拒绝非法决策参数：%j', async (args) => {
    const { call, recordDecision } = await setup()
    expect((await call('paper_decision', args)).isError).toBe(true)
    expect(recordDecision).not.toHaveBeenCalled()
  })

  it('允许边界长度文本与零行情时间，保存首尾空白', async () => {
    const { call, recordDecision } = await setup()
    const boundary = { ...input, summary: ' 界' + '界'.repeat(497) + ' ', reasoning: '界'.repeat(4000), dataAt: 0 }
    expect((await call('paper_decision', boundary)).isError).toBe(false)
    expect(recordDecision.mock.calls[0]?.[0]).toEqual(boundary)
  })

  it('允许有效Unix毫秒时间的上限', async () => {
    const { call, recordDecision } = await setup()
    const boundary = { ...input, dataAt: 8640000000000000 }
    expect((await call('paper_decision', boundary)).isError).toBe(false)
    expect(recordDecision.mock.calls[0]?.[0]).toEqual(boundary)
  })

  it.each([
    { limit: 0 }, { limit: 201 }, { limit: 1.5 }, { limit: '1' }, { limit: 1, cursor: '' },
    { limit: 1, cursor: '01' }, { limit: 1, cursor: '-1' }, { limit: 1, cursor: '1\n' },
    { limit: 1, cursor: '9007199254740992' }, { limit: 1, symbol: 'btcusdt' },
    { limit: 1, actorId: 'bad actor' }, { limit: 1, actorId: 'agent:one\n' },
    { limit: 1, roundId: '' }, { limit: 1, roundId: 'x'.repeat(129) },
  ])('查询前拒绝非法分页和筛选参数：%j', async (args) => {
    const { call, decisions } = await setup()
    expect((await call('paper_decisions', args)).isError).toBe(true)
    expect(decisions).not.toHaveBeenCalled()
  })

  it('保留服务写入与查询失败，并在已取消调用中停止写入', async () => {
    const { ctx, call, recordDecision, decisions, agent } = await setup()
    recordDecision.mockRejectedValueOnce(new Error('决策幂等编号已被其他内容使用。'))
    expect((await call('paper_decision', input)).content).toEqual([{ type: 'text', text: 'Error: 决策幂等编号已被其他内容使用。' }])
    decisions.mockRejectedValueOnce(new Error('决策账本暂不可读。'))
    expect((await call('paper_decisions', { limit: 1 })).isError).toBe(true)
    const controller = new AbortController()
    controller.abort()
    const cancelled = await ctx.tools.execute({ name: 'paper_decision', arguments: input, agent,
      callId: ToolCallId('cancelled'), signal: controller.signal })
    expect(cancelled.isError).toBe(true)
    expect(recordDecision).toHaveBeenCalledTimes(1)
  })

  it('在返回模型前拒绝含额外字段的服务响应', async () => {
    const { call, recordDecision, decisions, decision } = await setup()
    const privateDecision = { ...decision, privateNotes: '私有字段' }
    recordDecision.mockResolvedValueOnce({ decision: privateDecision, replayed: false })
    decisions.mockResolvedValueOnce({ records: [privateDecision], nextCursor: null })
    expect((await call('paper_decision', input)).isError).toBe(true)
    expect((await call('paper_decisions', { limit: 1 })).isError).toBe(true)
  })

  it('提供只依赖输入的可重放卡片并保持独占执行', async () => {
    const { ctx, agent, signal, recordDecision, decisions } = await setup()
    expect(ctx.tools.get('paper_decision')?.presentCall?.(input)).toEqual({
      card: 'generic', title: '记录模拟交易决策', kind: 'other', rawInput: input,
    })
    expect(ctx.tools.get('paper_decisions')?.presentCall?.({ limit: 1 })).toEqual({
      card: 'generic', title: '读取模拟交易决策', kind: 'read', rawInput: { limit: 1 },
    })
    for (const [name, args] of [['paper_decision', input], ['paper_decisions', { limit: 1 }]] as const) {
      expect(ctx.tools.get(name)?.presentCall?.(null)).toBeUndefined()
      expect(ctx.tools.executionMode({ name, arguments: args, callId: ToolCallId('mode'), agent, signal })).toEqual({ kind: 'exclusive' })
    }
    expect(recordDecision).not.toHaveBeenCalled()
    expect(decisions).not.toHaveBeenCalled()
  })

  it('向模型明确说明日志、执行状态与委托关联规则', async () => {
    const { ctx } = await setup()
    expect(ctx.tools.schemas().map(schema => ({ name: schema.name, description: schema.description }))).toMatchInlineSnapshot(`
      [
        {
          "description": "记录本轮模拟交易判断，包括观望、开仓、平仓、减仓或撤单的摘要、分析原因及行情时间；记录决策不会提交订单。每轮使用roundId关联判断，summary为1至500字符，reasoning为1至4000字符，两者必须含非空白内容。dataAt为所依据行情的毫秒时间。仅executed状态提供orderId，关联当前智能体实际提交的委托；executed表示委托已提交，是否成交以order.status为准。相同requestId与相同内容重试返回原记录，修改内容必须更换requestId。操作主体由当前智能体自动提供。",
          "name": "paper_decision",
        },
        {
          "description": "分页读取共享模拟账户的持久化决策，支持按symbol、actorId和roundId筛选；省略筛选时返回所有智能体的记录。limit为1至200的整数；下一页使用nextCursor，null表示结束。order是当前账本中关联的真实委托，无关联时为null；金额和数量保留十进制字符串。",
          "name": "paper_decisions",
        },
      ]
    `)
  })
})
