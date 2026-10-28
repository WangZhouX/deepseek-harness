/** 共享模拟交易服务的真实账本、并发、幂等与取消生命周期。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { DatabaseSync } from 'node:sqlite'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '@deepseek-ai/dsh-host-market-binance'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PaperTrading, { Config } from '../src/index.ts'
import type { PaperActor, PaperActorId, PaperCommand, PaperDecisionRoundId, PaperRecordId, PaperRequestId, PlaceOrderCommand, RecordPaperDecision } from '../src/types.ts'

const contexts: Context[] = []
const directories: string[] = []
const actor: PaperActor = { kind: 'agent', name: '策略甲', id: brandString<PaperActorId>('agent:one'), agentId: 'one', sessionId: 'one' }
const signal = () => new AbortController().signal
const requestId = (value: string) => brandString<PaperRequestId>(value)
const create: PaperCommand = { operation: 'create-account', requestId: requestId('create'), name: '共享账户', initialCapital: '1000', asset: 'USDT' }
const order = (id: string, quantity = '1'): PlaceOrderCommand => ({
  operation: 'place-order', requestId: requestId(id), product: 'usdm', symbol: 'BTCUSDT',
  side: 'long', type: 'market', quantity, leverage: 1,
})
const decision = (id: string, overrides: Partial<RecordPaperDecision> = {}): RecordPaperDecision => ({
  requestId: requestId(id), roundId: brandString<PaperDecisionRoundId>('round:1'), symbol: 'BTCUSDT', action: 'hold', status: 'skipped',
  summary: '继续观察', reasoning: '当前报价不足以确认方向。', dataAt: 1000, ...overrides,
})

function quote(symbol = 'BTCUSDT', ask = '100', bid = '100', mark = '100'): ExecutionQuote {
  return {
    symbol, baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
    observedAt: Date.now(), exchangeTime: Date.now(), markPrice: mark,
    bids: [{ price: bid, quantity: '100' }], asks: [{ price: ask, quantity: '100' }],
    rules: { priceTick: '0.1', minPrice: '0.1', maxPrice: '1000000', quantityStep: '0.001', minQuantity: '0.001', maxQuantity: '1000',
      marketQuantityStep: '0.001', marketMinQuantity: '0.001', marketMaxQuantity: '1000', minNotional: '1' },
  }
}

async function service(path = ':memory:', readQuote = vi.fn(async ({ symbol }: { symbol: string }) => quote(symbol)), overrides: Partial<Config> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('tradingMarket', { executionQuote: readQuote })
  const fiber = await ctx.plugin(PaperTrading, new Config({
    databasePath: path, updateIntervalMs: 1000, quoteMaxAgeMs: 5000, makerFeeRate: '0.0005', takerFeeRate: '0.001',
    maxLeverage: 10, maxPositions: 10, maxOpenOrders: 10, snapshotHistoryLimit: 2, maxRecords: 1000, ...overrides,
  }))
  return { ctx, fiber, trading: ctx.paperTrading, readQuote }
}

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('共享模拟交易服务', () => {
  it('只读名称目录缺省为空，注册只允许一个提供者且卸载后恢复缺省', async () => {
    const { ctx, trading, readQuote } = await service()
    expect(await trading.resolveActorNames([actor], signal())).toEqual(new Map())
    const resolver = vi.fn(async (_actors: readonly PaperActor[], _signal: AbortSignal) => new Map([[actor.id, 'eth']]))
    const provider = await ctx.plugin((scope) => {
      scope.effect(() => trading.registerActorNameResolver(resolver), '测试名称目录')
    })
    expect(await trading.resolveActorNames([actor], signal())).toEqual(new Map([[actor.id, 'eth']]))
    expect(resolver.mock.calls[0]?.[0]).toEqual([actor])
    expect(() => trading.registerActorNameResolver(resolver)).toThrow(/只能注册一个/)
    await provider.dispose()
    expect(await trading.resolveActorNames([actor], signal())).toEqual(new Map())
    const remove = trading.registerActorNameResolver(resolver)
    remove()
    remove()
    expect(await trading.resolveActorNames([actor], signal())).toEqual(new Map())
    const replacement = trading.registerActorNameResolver(resolver)
    remove()
    expect(await trading.resolveActorNames([actor], signal())).toEqual(new Map([[actor.id, 'eth']]))
    replacement()
    expect(readQuote).not.toHaveBeenCalled()
  })

  it('名称解析传递调用与服务卸载信号，取消后不返回目录结果', async () => {
    const { trading, fiber } = await service()
    const cancellation = new AbortController()
    cancellation.abort(new Error('停止姓名读取'))
    await expect(trading.resolveActorNames([actor], cancellation.signal)).rejects.toThrow('停止姓名读取')
    const started = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<ReadonlyMap<PaperActorId, string>>()
    trading.registerActorNameResolver(async (_actors, active) => { started.resolve(active); return release.promise })
    const pending = trading.resolveActorNames([actor], signal())
    const active = await started.promise
    await fiber.dispose()
    expect(active.aborted).toBe(true)
    release.resolve(new Map([[actor.id, '不应返回']]))
    await expect(pending).rejects.toThrow(/卸载/)
    await expect(trading.resolveActorNames([actor], signal())).rejects.toThrow(/卸载/)
    expect(() => trading.registerActorNameResolver(async () => new Map())).toThrow(/卸载/)
  })

  it('名称目录读取中取消调用会传递给提供者且不接受迟到结果', async () => {
    const { trading } = await service()
    const started = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<ReadonlyMap<PaperActorId, string>>()
    trading.registerActorNameResolver(async (_actors, active) => { started.resolve(active); return release.promise })
    const cancellation = new AbortController()
    const pending = trading.resolveActorNames([actor], cancellation.signal)
    const active = await started.promise
    cancellation.abort(new Error('停止名称读取'))
    expect(active.aborted).toBe(true)
    release.resolve(new Map([[actor.id, '迟到目录']]))
    await expect(pending).rejects.toThrow('停止名称读取')
  })

  it('独立决策不访问行情或改变资金，同requestId仍可执行交易命令', async () => {
    const { trading, readQuote } = await service()
    const before = await trading.snapshot(signal())
    const result = await trading.recordDecision(decision('create'), actor, signal())
    expect(result).toMatchObject({ replayed: false, decision: { actor, order: null, summary: '继续观察' } })
    expect(await trading.snapshot(signal())).toEqual(before)
    expect(readQuote).not.toHaveBeenCalled()
    expect(await trading.execute(create, actor, signal())).toMatchObject({ status: 'created' })
    expect((await trading.decisions({ limit: 10 })).records).toEqual([result.decision])
  })

  it('执行决策校验真实委托的主体、合约及动作，挂单和撤单保持真实状态', async () => {
    const { trading } = await service()
    await trading.execute(create, actor, signal())
    const placed = await trading.execute({ ...order('pending'), type: 'limit', price: '95' }, actor, signal())
    const request = decision('placed', { action: 'open-long', status: 'executed', orderId: placed.recordId })
    const accepted = await trading.recordDecision(request, actor, signal())
    expect(accepted.decision.order).toMatchObject({ id: placed.recordId, status: 'new' })
    for (const override of [{ action: 'open-short' }, { action: 'close' }, { action: 'reduce' }, { action: 'hold' },
      { symbol: 'ETHUSDT' }, { action: 'cancel' }] as const) {
      await expect(trading.recordDecision({ ...request, requestId: requestId(`bad:${JSON.stringify(override).length}`), ...override }, actor, signal()))
        .rejects.toMatchObject({ code: 'order-mismatch' })
    }
    await expect(trading.recordDecision({ ...request, requestId: requestId('other') }, { ...actor, id: brandString<PaperActorId>('agent:two') }, signal()))
      .rejects.toMatchObject({ code: 'order-mismatch' })
    await expect(trading.recordDecision({ ...request, requestId: requestId('missing'), orderId: brandString<PaperRecordId>('missing') }, actor, signal()))
      .rejects.toMatchObject({ code: 'order-not-found' })
    await trading.execute({ operation: 'cancel-order', requestId: requestId('cancel'), orderId: placed.recordId }, actor, signal())
    expect((await trading.recordDecision(request, actor, signal())).decision.order?.status).toBe('cancelled')
    expect((await trading.recordDecision(decision('cancelled', { action: 'cancel', status: 'executed', orderId: placed.recordId }), actor, signal()))
      .decision.order?.status).toBe('cancelled')
    const page = await trading.decisions({ limit: 10 })
    expect(page.records).toHaveLength(2)
    expect(page.records.every(record => record.order?.status === 'cancelled')).toBe(true)
  })

  it('平仓和减仓决策只关联实际平仓委托，不改账户快照或旧交易工具数据', async () => {
    const { trading } = await service()
    await trading.execute(create, actor, signal())
    await trading.execute(order('open'), actor, signal())
    const positionId = (await trading.snapshot(signal())).positions[0]!.id
    const closed = await trading.execute({ operation: 'close-position', requestId: requestId('reduce'), positionId, quantity: '0.5' }, actor, signal())
    const before = await trading.snapshot(signal())
    for (const action of ['reduce', 'close'] as const) {
      expect((await trading.recordDecision(decision(action, { action, status: 'executed', orderId: closed.recordId }), actor, signal()))
        .decision.order).toMatchObject({ effect: 'close', status: 'filled', quantity: '0.5' })
    }
    expect(await trading.snapshot(signal())).toEqual(before)
    expect((await trading.records({ kind: 'orders', limit: 10 })).records).toHaveLength(2)
  })

  it.each([
    { summary: '' }, { summary: '   ' }, { summary: '甲'.repeat(501) }, { reasoning: '' }, { reasoning: '甲'.repeat(4001) },
    { requestId: requestId('尾随\n') }, { roundId: brandString<PaperDecisionRoundId>('round\n') }, { symbol: 'BTCUSDT\n' },
    { dataAt: -1 }, { dataAt: 1.5 }, { dataAt: Infinity }, { dataAt: Number.MAX_SAFE_INTEGER + 1 }, { dataAt: 8640000000000001 },
    { status: 'executed' }, { orderId: brandString<PaperRecordId>('unexpected') },
  ])('决策请求拒绝不完整内容或非法边界%j', async (override) => {
    const { trading } = await service()
    await expect(trading.recordDecision(decision('invalid', override), actor, signal())).rejects.toMatchObject({ code: 'invalid-decision' })
    expect((await trading.decisions({ limit: 10 })).records).toEqual([])
  })

  it('共用队列在入队时固定请求和身份，取消的等待决策不会落盘', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<ExecutionQuote>()
    const { trading } = await service(':memory:', vi.fn(async () => { started.resolve(undefined); return release.promise }))
    await trading.execute(create, actor, signal())
    const orderTask = trading.execute(order('blocking'), actor, signal())
    await started.promise
    const request = decision('captured')
    const owner = { ...actor }
    const captured = trading.recordDecision(request, owner, signal())
    request.summary = '不应覆盖已经入队的决策'
    owner.id = brandString<PaperActorId>('agent:forged')
    const cancellation = new AbortController()
    const cancelled = trading.recordDecision(decision('cancelled'), actor, cancellation.signal)
    const rejected = expect(cancelled).rejects.toThrow('取消等待决策')
    cancellation.abort(new Error('取消等待决策'))
    release.resolve(quote())
    await orderTask
    expect((await captured).decision).toMatchObject({ summary: '继续观察', actor: { id: actor.id } })
    await rejected
    expect((await trading.decisions({ limit: 10 })).records).toHaveLength(1)
  })

  it.each([{ limit: 0 }, { limit: 201 }, { limit: 1.1 }, { limit: 1, cursor: '01' }, { limit: 1, cursor: '1\n' },
    { limit: 1, cursor: '9007199254740992' }, { limit: 1, actorId: brandString<PaperActorId>('伪造') },
    { limit: 1, roundId: brandString<PaperDecisionRoundId>('bad\n') }, { limit: 1, symbol: 'btcusdt' }])('决策查询在服务入口拒绝非法分页%j', async (query) => {
    const { trading } = await service()
    await expect(trading.decisions(query)).rejects.toMatchObject({ code: 'invalid-query' })
  })

  it('账户由一次真实写入创建且读取快照不访问行情', async () => {
    const { trading, readQuote } = await service()
    expect((await trading.snapshot(signal())).account).toBeNull()
    expect(await trading.execute(create, actor, signal())).toMatchObject({ status: 'created', replayed: false })
    expect((await trading.snapshot(signal())).account).toMatchObject({ balance: '1000', available: '1000', equity: '1000' })
    expect(readQuote).not.toHaveBeenCalled()
  })

  it('快照上限必须能被账本容量容纳', async () => {
    await expect(service(':memory:', vi.fn(async () => quote()), { snapshotHistoryLimit: 1001 })).rejects.toThrow(/快照历史上限/)
  })

  it('数据库初始化失败后卸载仍完成清理', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-invalid-'))
    directories.push(directory)
    const path = join(directory, 'foreign.sqlite')
    const db = new DatabaseSync(path)
    db.exec('PRAGMA application_id = 7')
    db.close()
    await expect(service(path)).rejects.toThrow(/其他应用/)
  })

  it('未建账户的交易与无持仓的平仓均不读取报价', async () => {
    const { trading, readQuote } = await service()
    await expect(trading.execute(order('no-account'), actor, signal())).rejects.toMatchObject({ code: 'account-required' })
    await trading.execute(create, actor, signal())
    await expect(trading.execute({ operation: 'close-position', requestId: requestId('missing'), positionId: brandString<PaperRecordId>('missing') }, actor, signal()))
      .rejects.toMatchObject({ code: 'position-not-found' })
    expect(readQuote).not.toHaveBeenCalled()
    await expect(trading.records({ kind: 'orders', limit: 201 })).rejects.toThrow(/每页记录数/)
  })

  it('撤单释放预留资金且周期没有活动合约时不请求行情', async () => {
    vi.useFakeTimers()
    const { trading, readQuote } = await service()
    await trading.execute(create, actor, signal())
    await vi.advanceTimersByTimeAsync(1000)
    expect(readQuote).not.toHaveBeenCalled()
    const placed = await trading.execute({ ...order('limit-cancel'), operation: 'place-order', type: 'limit', price: '95' }, actor, signal())
    await trading.execute({ operation: 'cancel-order', requestId: requestId('cancel'), orderId: placed.recordId }, actor, signal())
    expect((await trading.snapshot(signal())).account?.frozen).toBe('0')
    await vi.advanceTimersByTimeAsync(1000)
    expect(readQuote).toHaveBeenCalledTimes(1)
  })

  it('重启恢复资金与同主体幂等回执，不重复取报价或扣费', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-service-'))
    directories.push(directory)
    const path = join(directory, 'paper.sqlite')
    const first = await service(path)
    await first.trading.execute(create, actor, signal())
    const result = await first.trading.execute(order('buy'), actor, signal())
    await first.fiber.dispose()
    const second = await service(path)
    expect(await second.trading.execute(order('buy'), actor, signal())).toEqual({ ...result, replayed: true })
    expect((await second.trading.snapshot(signal())).account).toMatchObject({ balance: '999.9', margin: '100' })
    expect(second.readQuote).not.toHaveBeenCalled()
    await expect(second.trading.execute(order('buy', '2'), actor, signal())).rejects.toThrow(/幂等/)
  })

  it('多个Agent争用共享资金时仅提交资金足够的交易', async () => {
    const { trading } = await service()
    await trading.execute(create, actor, signal())
    const results = await Promise.allSettled([
      trading.execute(order('first', '6'), actor, signal()),
      trading.execute(order('second', '6'), { ...actor, id: brandString<PaperActorId>('agent:two') }, signal()),
    ])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    const snapshot = await trading.snapshot(signal())
    expect(snapshot.account).toMatchObject({ balance: '999.4', margin: '600', available: '399.4' })
    expect(snapshot.positions[0]?.quantity).toBe('6')
    expect((await trading.records({ kind: 'trades', limit: 10 })).records).toHaveLength(1)
  })

  it('新开其他合约前也需要现有持仓的新鲜报价', async () => {
    const readQuote = vi.fn(async ({ symbol }: { symbol: string }) => quote(symbol))
    const { trading } = await service(':memory:', readQuote)
    await trading.execute(create, actor, signal())
    await trading.execute(order('btc'), actor, signal())
    readQuote.mockImplementation(async ({ symbol }) => symbol === 'BTCUSDT'
      ? { ...quote(symbol), observedAt: Date.now() - 6000 } : { ...quote(symbol), baseAsset: 'ETH' })
    await expect(trading.execute({ ...order('eth'), operation: 'place-order', symbol: 'ETHUSDT' }, actor, signal()))
      .rejects.toMatchObject({ code: 'quote-stale' })
    expect((await trading.records({ kind: 'orders', limit: 10 })).records).toHaveLength(1)
    readQuote.mockImplementation(async ({ symbol }) => {
      if (symbol === 'BTCUSDT') throw new Error('现有持仓报价不可用')
      return { ...quote(symbol), baseAsset: 'ETH' }
    })
    await expect(trading.execute({ ...order('eth-retry'), operation: 'place-order', symbol: 'ETHUSDT' }, actor, signal()))
      .rejects.toThrow('现有持仓报价不可用')
    expect((await trading.records({ kind: 'orders', limit: 10 })).records).toHaveLength(1)
  })

  it('平仓结算真实成交并从分页接口保留完整历史', async () => {
    const readQuote = vi.fn(async () => quote())
    const { trading } = await service(':memory:', readQuote)
    await trading.execute(create, actor, signal())
    await trading.execute(order('buy'), actor, signal())
    const position = (await trading.snapshot(signal())).positions[0]!
    readQuote.mockImplementation(async () => quote('BTCUSDT', '110', '110', '110'))
    await trading.execute({ operation: 'close-position', requestId: requestId('close'), positionId: position.id }, actor, signal())
    const snapshot = await trading.snapshot(signal())
    expect(snapshot.account?.balance).toBe('1009.79')
    expect(snapshot.positions).toEqual([])
    expect(snapshot.meta.historyTruncated).toBe(true)
    const first = await trading.records({ kind: 'ledger', limit: 1 })
    const second = await trading.records({ kind: 'ledger', limit: 10, cursor: first.nextCursor! })
    expect(first.records).toHaveLength(1)
    expect(second.records).toHaveLength(3)
    expect(second.nextCursor).toBeNull()
    await expect(trading.records({ kind: 'ledger', limit: 1, cursor: 'broken' })).rejects.toThrow(/游标/)
  })

  it('周期只采样一次共享合约报价并撮合等待中的限价单', async () => {
    vi.useFakeTimers()
    const readQuote = vi.fn(async () => quote('BTCUSDT', '101', '100', '100'))
    const { trading } = await service(':memory:', readQuote)
    await trading.execute(create, actor, signal())
    await trading.execute({ ...order('limit'), operation: 'place-order', type: 'limit', price: '95' }, actor, signal())
    expect((await trading.snapshot(signal())).orders[0]?.status).toBe('new')
    readQuote.mockImplementation(async () => quote('BTCUSDT', '94', '93', '94'))
    await vi.advanceTimersByTimeAsync(1000)
    expect((await trading.snapshot(signal())).orders[0]?.status).toBe('filled')
    expect(readQuote).toHaveBeenCalledTimes(2)
  })

  it('取消等待报价的交易不落盘，卸载后拒绝新操作', async () => {
    const started = Promise.withResolvers<undefined>()
    const readQuote = vi.fn((_request: { symbol: string }, abort?: AbortSignal) => new Promise<ExecutionQuote>((_resolve, reject) => {
      started.resolve(undefined)
      abort!.addEventListener('abort', () => {
        const reason: unknown = abort!.reason
        reject(reason instanceof Error ? reason : new Error('测试报价已取消'))
      }, { once: true })
    }))
    const { trading, fiber } = await service(':memory:', readQuote)
    await trading.execute(create, actor, signal())
    const cancellation = new AbortController()
    const pending = trading.execute(order('cancelled-before-fill'), actor, cancellation.signal)
    const rejected = expect(pending).rejects.toThrow('停止本次交易')
    await started.promise
    cancellation.abort(new Error('停止本次交易'))
    await rejected
    expect((await trading.snapshot(signal())).orders).toHaveLength(0)
    await fiber.dispose()
    await expect(trading.snapshot(signal())).rejects.toThrow(/卸载/)
    await expect(trading.execute(create, actor, signal())).rejects.toThrow(/卸载/)
    await expect(trading.records({ kind: 'orders', limit: 10 })).rejects.toThrow(/卸载/)
  })

  it('周期报价失败保留原持仓估值并记录诊断', async () => {
    vi.useFakeTimers()
    const readQuote = vi.fn(async () => quote())
    const { trading, ctx } = await service(':memory:', readQuote)
    const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await trading.execute(create, actor, signal())
    await trading.execute(order('hold'), actor, signal())
    readQuote.mockRejectedValueOnce(new Error('来源不可用'))
    await vi.advanceTimersByTimeAsync(1000)
    expect((await trading.snapshot(signal())).positions[0]?.markPrice).toBe('100')
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ message: '来源不可用' }))
    readQuote.mockRejectedValueOnce('外部来源非Error异常')
    await vi.advanceTimersByTimeAsync(1000)
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ message: '外部来源非Error异常' }))
  })

  it('执行报价失败不写入委托且失败后的队列继续工作', async () => {
    const readQuote = vi.fn(async () => quote())
    const { trading } = await service(':memory:', readQuote)
    await trading.execute(create, actor, signal())
    readQuote.mockRejectedValueOnce(new Error('执行来源不可用'))
    await expect(trading.execute(order('failed'), actor, signal())).rejects.toThrow('执行来源不可用')
    expect((await trading.records({ kind: 'orders', limit: 10 })).records).toHaveLength(0)
    expect(await trading.execute(order('next'), actor, signal())).toMatchObject({ status: 'filled' })
  })

  it('周期数据库失败只记录诊断，后续周期仍可采样', async () => {
    vi.useFakeTimers()
    const { trading, ctx } = await service()
    const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await trading.execute(create, actor, signal())
    await trading.execute(order('database-failure'), actor, signal())
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    prepare.mockImplementationOnce(() => { throw new Error('数据库暂不可读') })
    await vi.advanceTimersByTimeAsync(1000)
    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ message: '数据库暂不可读' }))
    prepare.mockRestore()
    await vi.advanceTimersByTimeAsync(1000)
    expect((await trading.snapshot(signal())).positions).toHaveLength(1)
  })

  it('卸载取消周期中的行情请求并等待任务退出，不积累重复采样', async () => {
    vi.useFakeTimers()
    const readQuote = vi.fn(async () => quote())
    const { trading, fiber, ctx } = await service(':memory:', readQuote)
    const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await trading.execute(create, actor, signal())
    await trading.execute(order('hold-dispose'), actor, signal())
    let aborted = false
    readQuote.mockImplementation((_request?: { symbol: string }, abort?: AbortSignal) => new Promise((_resolve, reject) => {
      abort!.addEventListener('abort', () => {
        aborted = true
        reject(new Error('周期已取消'))
      }, { once: true })
    }))
    await vi.advanceTimersByTimeAsync(3000)
    expect(readQuote).toHaveBeenCalledTimes(2)
    await fiber.dispose()
    expect(aborted).toBe(true)
    expect(warning).not.toHaveBeenCalled()
  })
})
