/** 模拟交易工具通过真实注册表验证参数、身份、响应及卸载。 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import type { ExecutionQuote, ExecutionQuoteRequest } from '@deepseek-ai/dsh-host-market-binance'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaperActor, PaperCommand, PaperReceipt, PaperRecordId, PaperRecordsPage, PaperRecordsQuery, PaperRequestId, PaperSnapshot } from '../src/types.ts'
import * as tools from '../src/tools.ts'
import PaperTrading, { Config } from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const emptySnapshot: PaperSnapshot = {
  account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
  meta: { revision: 0, asOf: 1000, pricingStatus: 'empty', historyLimit: 100, historyTruncated: false,
    policy: { makerFeeRate: '0.0002', takerFeeRate: '0.0005', maxLeverage: 10, marginModel: 'simplified-cross',
      fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' } },
}

async function setup(realService = false) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const execute = vi.fn(async (command: PaperCommand, _actor: PaperActor, _signal: AbortSignal): Promise<PaperReceipt> => ({
    operation: command.operation, requestId: command.requestId, recordId: 'record-1' as PaperReceipt['recordId'],
    revision: 1, status: 'filled', replayed: false,
  }))
  const snapshot = vi.fn((_signal?: AbortSignal) => Promise.resolve(emptySnapshot))
  const records = vi.fn((_query: PaperRecordsQuery): Promise<PaperRecordsPage> => Promise.resolve({
    kind: 'orders', records: [], nextCursor: null, revision: 1,
  }))
  const executionQuote = vi.fn((_request: ExecutionQuoteRequest, _signal?: AbortSignal): Promise<ExecutionQuote> => Promise.resolve({
    symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
    observedAt: Date.now(), exchangeTime: Date.now(), markPrice: '100',
    bids: [{ price: '100', quantity: '100' }], asks: [{ price: '100', quantity: '100' }],
    rules: { priceTick: '0.1', minPrice: '0.1', maxPrice: '1000000', quantityStep: '0.001', minQuantity: '0.001',
      maxQuantity: '1000', marketQuantityStep: '0.001', marketMinQuantity: '0.001', marketMaxQuantity: '1000', minNotional: '1' },
  }))
  ctx.provide('tradingMarket', { executionQuote })
  if (realService) {
    await ctx.plugin(PaperTrading, new Config({
      databasePath: ':memory:', updateIntervalMs: 2_147_483_647, quoteMaxAgeMs: 5000,
      makerFeeRate: '0.0005', takerFeeRate: '0.001', maxLeverage: 10, maxPositions: 10,
      maxOpenOrders: 10, snapshotHistoryLimit: 100, maxRecords: 1000,
    }))
  } else ctx.provide('paperTrading', { execute, snapshot, records })
  const fiber = await ctx.plugin(tools)
  const session = Session.create(SessionId('real-agent'))
  const agent: Agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal),
  }
  const unregister = ctx.agents.register(agent)
  const signal = new AbortController().signal
  const call = (name: string, args: unknown, caller: Agent | null = agent) => ctx.tools.execute({
    name, arguments: args, callId: ToolCallId('call-1'), rootCallId: ToolCallId('root-1'), signal,
    ...caller === null ? {} : { agent: caller },
  })
  return { ctx, execute, snapshot, records, executionQuote, fiber, agent, signal, call, unregister }
}

const order = { requestId: 'request-1', product: 'usdm', symbol: 'BTCUSDT', side: 'long', type: 'market', quantity: '0.002', leverage: 2 }

describe('模拟交易工具', () => {
  it('为所有调用者注册工具，并随插件卸载删除', async () => {
    const { ctx, fiber } = await setup()
    expect(ctx.tools.schemas().map(schema => schema.name).sort()).toEqual([
      'paper_account', 'paper_cancel_order', 'paper_candles', 'paper_close_position', 'paper_decision', 'paper_decisions',
      'paper_market', 'paper_order', 'paper_records',
    ])
    await fiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
  })

  it('公开报价只返回最优双侧价档、标记价格和完整规则，保留十进制精度', async () => {
    const { call, executionQuote, signal, execute, snapshot, records } = await setup()
    const quote = await executionQuote({ symbol: 'BTCUSDT' })
    executionQuote.mockClear()
    executionQuote.mockResolvedValueOnce({ ...quote, observedAt: 1234, exchangeTime: 1200,
      markPrice: '100.00000000000000000001',
      bids: [{ price: '99.99999999999999999999', quantity: '0.123456789123456789' }, { price: '99', quantity: '10' }],
      asks: [{ price: '100.00000000000000000002', quantity: '0.000000000000000001' }, { price: '101', quantity: '20' }],
    })
    const result = await call('paper_market', { symbol: 'BTCUSDT' })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(JSON.stringify(result.content))
    expect(result.value).toEqual({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
      contractType: 'PERPETUAL', status: 'TRADING', observedAt: 1234, exchangeTime: 1200,
      markPrice: '100.00000000000000000001',
      bestBid: { price: '99.99999999999999999999', quantity: '0.123456789123456789' },
      bestAsk: { price: '100.00000000000000000002', quantity: '0.000000000000000001' }, rules: quote.rules,
    })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
    expect(executionQuote).toHaveBeenCalledExactlyOnceWith({ symbol: 'BTCUSDT' }, signal)
    expect(execute).not.toHaveBeenCalled()
    expect(snapshot).not.toHaveBeenCalled()
    expect(records).not.toHaveBeenCalled()
  })

  it.each(['btcusdt', '', 'X'.repeat(81), 'BTCUSDT\n'])('公开报价在请求前拒绝非法symbol：%j', async (symbol) => {
    const { call, executionQuote } = await setup()
    const result = await call('paper_market', { symbol })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('symbol必须')
    expect(executionQuote).not.toHaveBeenCalled()
  })

  it('公开报价拒绝无智能体、伪造对象和过期智能体', async () => {
    const { call, agent, unregister, executionQuote } = await setup()
    const anonymous = await call('paper_market', { symbol: 'BTCUSDT' }, null)
    expect(anonymous.isError).toBe(true)
    expect(JSON.stringify(anonymous.content)).toContain('当前已注册的真实智能体')
    const forged = await call('paper_market', { symbol: 'BTCUSDT' }, { ...agent })
    expect(forged.isError).toBe(true)
    expect(JSON.stringify(forged.content)).toContain('当前已注册的真实智能体')
    await unregister()
    const expired = await call('paper_market', { symbol: 'BTCUSDT' }, agent)
    expect(expired.isError).toBe(true)
    expect(JSON.stringify(expired.content)).toContain('当前已注册的真实智能体')
    expect(executionQuote).not.toHaveBeenCalled()
  })

  it('公开报价保留上游失败，并将调用取消传递到行情请求', async () => {
    const { ctx, call, executionQuote, agent } = await setup()
    executionQuote.mockRejectedValueOnce(new Error('公开报价暂不可用。'))
    expect((await call('paper_market', { symbol: 'BTCUSDT' })).content).toEqual([{ type: 'text', text: 'Error: 公开报价暂不可用。' }])
    const cancelled = new AbortController()
    cancelled.abort()
    expect((await ctx.tools.execute({ name: 'paper_market', arguments: { symbol: 'BTCUSDT' },
      callId: ToolCallId('cancelled'), agent, signal: cancelled.signal })).isError).toBe(true)
    expect(executionQuote).toHaveBeenCalledTimes(1)
    const controller = new AbortController()
    executionQuote.mockImplementationOnce((_request, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('公开报价读取已取消。')) }, { once: true })
      controller.abort()
    }))
    const interrupted = await ctx.tools.execute({ name: 'paper_market', arguments: { symbol: 'BTCUSDT' },
      callId: ToolCallId('interrupted'), agent, signal: controller.signal })
    expect(interrupted.isError).toBe(true)
    expect(executionQuote.mock.calls[1]?.[1]).toBe(controller.signal)
    expect(controller.signal.aborted).toBe(true)
  })

  it('只使用真实运行时身份开仓，并传递取消信号', async () => {
    const { execute, call, signal, agent } = await setup()
    const result = await call('paper_order', order)
    expect(result.isError).toBe(false)
    expect(execute).toHaveBeenCalledExactlyOnceWith({ operation: 'place-order', ...order }, {
      kind: 'agent', id: `agent:${agent.id}`, name: agent.id, agentId: agent.id, sessionId: agent.session.id,
      callId: 'call-1', rootCallId: 'root-1',
    }, signal)
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({
      operation: 'place-order', requestId: 'request-1', recordId: 'record-1', revision: 1, status: 'filled', replayed: false,
    }) }])
  })

  it('只读账户返回十进制总览及全部挂单，历史通过独立工具分页', async () => {
    const { call, snapshot, signal } = await setup()
    const result = await call('paper_account', {})
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('账户读取失败')
    expect(result.value).toEqual({ account: null, positions: [], orders: [], statistics: null, meta: emptySnapshot.meta })
    for (const history of ['trades', 'closedTrades', 'ledger', 'risk', 'equity']) expect(result.value).not.toHaveProperty(history)
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(signal)
    snapshot.mockResolvedValueOnce({ ...emptySnapshot, statistics: {
      netPnl: '1.00000000000000000001', returnPercent: '0.1', maxDrawdownPercent: '0', winRatePercent: '50',
      closedTrades: 2, profitFactor: '2', contracts: [{ symbol: 'BTCUSDT', pnl: '1.00000000000000000001', trades: 2 }],
    } })
    const withStatistics = await call('paper_account', {})
    expect(withStatistics.isError).toBe(false)
    if (withStatistics.isError) throw new Error('统计读取失败')
    expect(withStatistics.value).toMatchObject({ statistics: { netPnl: '1.00000000000000000001' } })
    const pending = { id: brandString<PaperReceipt['recordId']>('order-new'), product: 'usdm' as const,
      symbol: 'BTCUSDT', side: 'long' as const, type: 'limit' as const, price: '1', quantity: '1', filled: '0',
      quantityAsset: 'BTC', status: 'new' as const, createdAt: 1, actor: { kind: 'human' as const, name: '用户', id: brandString<PaperActor['id']>('human:operator') },
      priceAsset: 'USDT', effect: 'open' as const }
    snapshot.mockResolvedValueOnce({ ...emptySnapshot, orders: [pending, { ...pending, id: brandString<PaperRecordId>('filled'), status: 'filled' }] })
    const activeOrders = await call('paper_account', {})
    expect(activeOrders.isError).toBe(false)
    if (activeOrders.isError) throw new Error('挂单读取失败')
    expect(activeOrders.value).toMatchObject({ orders: [pending] })
  })

  it('保留限价文本，并允许按完整仓位或十进制数量平仓', async () => {
    const { execute, call } = await setup()
    await call('paper_order', { ...order, type: 'limit', price: '99999.00000001' })
    expect(execute.mock.calls[0]?.[0]).toEqual({ operation: 'place-order', ...order, type: 'limit', price: '99999.00000001' })
    await call('paper_close_position', { requestId: 'close-all', positionId: 'position-1' })
    expect(execute.mock.calls[1]?.[0]).toEqual({ operation: 'close-position', requestId: 'close-all', positionId: 'position-1' })
    await call('paper_close_position', { requestId: 'close-part', positionId: 'position-1', quantity: '0.00000001' })
    expect(execute.mock.calls[2]?.[0]).toEqual({ operation: 'close-position', requestId: 'close-part', positionId: 'position-1', quantity: '0.00000001' })
  })

  it('撤单保留幂等编号，记录查询保留分页边界', async () => {
    const { call, execute, records } = await setup()
    await call('paper_cancel_order', { requestId: 'cancel-1', orderId: 'order-1' })
    expect(execute.mock.calls[0]?.[0]).toEqual({ operation: 'cancel-order', requestId: 'cancel-1', orderId: 'order-1' })
    expect((await call('paper_records', { kind: 'orders', limit: 10 })).isError).toBe(false)
    expect(records).toHaveBeenLastCalledWith({ kind: 'orders', limit: 10 })
    expect((await call('paper_records', { kind: 'trades', cursor: '1', limit: 1 })).isError).toBe(false)
    expect(records).toHaveBeenLastCalledWith({ kind: 'trades', cursor: '1', limit: 1 })
  })

  it.each([
    ['paper_account', { actor: { kind: 'human' } }],
    ['paper_market', { symbol: 'BTCUSDT', actor: { kind: 'human' } }],
    ['paper_order', { ...order, agentId: 'forged' }],
    ['paper_close_position', { requestId: 'x', positionId: 'p', source: 'human' }],
    ['paper_cancel_order', { requestId: 'x', orderId: 'o', actor: {} }],
    ['paper_records', { kind: 'orders', limit: 1, sessionId: 'forged' }],
  ])('在%s拒绝额外身份参数', async (name, args) => {
    const { call, execute, snapshot, records, executionQuote } = await setup()
    const result = await call(name, args)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('不支持参数')
    expect(execute).not.toHaveBeenCalled()
    expect(snapshot).not.toHaveBeenCalled()
    expect(records).not.toHaveBeenCalled()
    expect(executionQuote).not.toHaveBeenCalled()
  })

  it('拒绝无Agent或同编号的伪造Agent对象', async () => {
    const { call, agent, execute, unregister } = await setup()
    expect((await call('paper_order', order, null)).isError).toBe(true)
    expect((await call('paper_order', order, { ...agent })).isError).toBe(true)
    await unregister()
    expect((await call('paper_order', order, agent)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    { ...order, quantity: 0.002 }, { ...order, product: 'coinm' }, { ...order, leverage: 1.5 },
  ])('在执行前拒绝错误参数类型或不支持的产品', async (args) => {
    const { call, execute } = await setup()
    expect((await call('paper_order', args)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it('保留服务错误与取消，不把失败包装成成功回执', async () => {
    const { ctx, call, execute, snapshot, records, agent } = await setup()
    execute.mockRejectedValueOnce(new Error('模拟可用资金不足。'))
    expect((await call('paper_order', order)).content).toEqual([{ type: 'text', text: 'Error: 模拟可用资金不足。' }])
    snapshot.mockRejectedValueOnce(new Error('账本暂不可读。'))
    expect((await call('paper_account', {})).isError).toBe(true)
    records.mockRejectedValueOnce(new Error('分页游标无效。'))
    expect((await call('paper_records', { kind: 'orders', limit: 1 })).isError).toBe(true)
    const controller = new AbortController()
    controller.abort()
    const cancelled = await ctx.tools.execute({ name: 'paper_order', arguments: order, callId: ToolCallId('cancelled'), agent, signal: controller.signal })
    expect(cancelled.isError).toBe(true)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('每个工具提供可重放卡片，写操作保持独占执行', async () => {
    const { ctx, agent, signal } = await setup()
    for (const [name, args] of [
      ['paper_account', {}], ['paper_market', { symbol: 'BTCUSDT' }], ['paper_order', order],
      ['paper_close_position', { requestId: 'x', positionId: 'p' }],
      ['paper_cancel_order', { requestId: 'x', orderId: 'o' }], ['paper_records', { kind: 'orders', limit: 1 }],
    ] as const) {
      const tool = ctx.tools.get(name)
      const view = tool?.presentCall?.(args)
      expect(view).toMatchObject({ card: 'generic' })
      expect(typeof view?.title).toBe('string')
      expect(tool?.presentCall?.(null)).toBeUndefined()
      expect(ctx.tools.executionMode({ name, arguments: args, callId: ToolCallId('mode'), agent, signal })).toEqual({ kind: 'exclusive' })
    }
  })

  it('真实账户开仓后工具输出公开持仓及非空历史，不泄漏引擎私有字段', async () => {
    const { ctx, call, signal } = await setup(true)
    await ctx.paperTrading.execute({ operation: 'create-account', requestId: brandString<PaperRequestId>('human-create'),
      name: '用户账户', initialCapital: '1000', asset: 'USDT',
    }, { kind: 'human', id: brandString<PaperActor['id']>('human:operator'), name: '用户' }, signal)
    const placed = await call('paper_order', { ...order, quantity: '1' })
    expect(placed.isError).toBe(false)
    const account = await call('paper_account', {})
    expect(account.isError).toBe(false)
    if (account.isError) throw new Error(JSON.stringify(account.content))
    expect(account.value).toMatchObject({ positions: [{ quantity: '1', actor: { agentId: 'real-agent' } }] })
    for (const kind of ['orders', 'trades'] as const) {
      const page = await call('paper_records', { kind, limit: 10 })
      expect(page.isError).toBe(false)
      if (page.isError) throw new Error(JSON.stringify(page.content))
      expect(page.value).toMatchObject({ kind, records: [{ quantity: '1' }] })
    }
    expect(JSON.stringify(account.value)).not.toMatch(/entryNotional|markObservedAt|reservedMargin/)
  })

  it.each([
    { ...order, quantity: '-1' }, { ...order, quantity: '1e3' }, { ...order, quantity: '0' },
    { ...order, quantity: '1'.repeat(81) }, { ...order, requestId: '中文' }, { ...order, requestId: 'x'.repeat(129) },
    { ...order, requestId: '' }, { ...order, symbol: 'btcusdt' }, { ...order, symbol: 'X'.repeat(81) },
    { ...order, leverage: 0 }, { ...order, leverage: 126 }, { ...order, type: 'limit' },
    { ...order, type: 'market', price: '1' }, { ...order, type: 'limit', price: '-1' },
    { ...order, requestId: 'request\n' }, { ...order, symbol: 'BTCUSDT\n' },
    { ...order, quantity: '1\n' }, { ...order, type: 'limit', price: '1\n' },
  ])('执行前拒绝非法十进制、编号、产品代码、杠杆与价格组合', async (args) => {
    const { call, execute } = await setup()
    const result = await call('paper_order', args)
    expect(result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    ['paper_close_position', { requestId: 'x', positionId: '中文' }],
    ['paper_close_position', { requestId: 'x', positionId: 'p', quantity: '0.000' }],
    ['paper_cancel_order', { requestId: 'x', orderId: 'bad id' }],
    ['paper_records', { kind: 'orders', limit: 0 }],
    ['paper_records', { kind: 'orders', limit: 201 }],
    ['paper_records', { kind: 'orders', limit: 1, cursor: '' }],
    ['paper_records', { kind: 'orders', limit: 1, cursor: '9007199254740992' }],
    ['paper_records', { kind: 'orders', limit: 1, cursor: '1\n' }],
  ])('拒绝非法平仓、撤单与分页请求', async (name, args) => {
    const { call, execute, records } = await setup()
    expect((await call(name, args)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    expect(records).not.toHaveBeenCalled()
  })
})
