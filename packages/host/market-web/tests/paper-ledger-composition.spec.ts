/** 真实Loader、SQLite账本、HTTP与网页解码器的跨层验收；仅公开行情使用受控输入。 */
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '@deepseek-ai/dsh-host-market-binance'
import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import PaperTrading from '../../paper-trading/src/index.ts'
import { PaperRepository } from '../../paper-trading/src/repository.ts'
import { parsePaperReceipt } from '../../paper-trading/src/repository-codec.ts'
import type { PaperActor, PaperActorId, PaperAsset, PaperCommand, PaperDecisionRoundId, PaperDecisionsPage,
  PaperRecordsPage, PaperRecordId, PaperRequestId, PaperSnapshot } from '../../paper-trading/src/types.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as PaperHttp from '../src/paper-http.ts'
import * as PaperActorNames from '../src/paper-actor-names.ts'
import { decodePaperSnapshot } from '../src/web/paper-decode.ts'

const contexts: Context[] = []
const directories: string[] = []
const requestId = (value: string) => brandString<PaperRequestId>(value)

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

function quote(asset: PaperAsset, ask = '101', bid = '99', mark = '100'): ExecutionQuote {
  return {
    symbol: `BTC${asset}`, baseAsset: 'BTC', quoteAsset: asset, marginAsset: asset,
    contractType: 'PERPETUAL', status: 'TRADING', observedAt: Date.now(), exchangeTime: Date.now(), markPrice: mark,
    bids: [{ price: bid, quantity: '100' }], asks: [{ price: ask, quantity: '100' }],
    rules: { priceTick: '0.1', minPrice: '0.1', maxPrice: '1000000', quantityStep: '0.1', minQuantity: '0.1', maxQuantity: '100',
      marketQuantityStep: '0.1', marketMinQuantity: '0.1', marketMaxQuantity: '100', minNotional: '5' },
  }
}

async function boot(readQuote: (symbol: string) => ExecutionQuote, existingDirectory?: string) {
  const directory = existingDirectory ?? await mkdtemp(join(tmpdir(), 'dsh-paper-ledger-composition-'))
  if (existingDirectory === undefined) directories.push(directory)
  const context = new Context()
  contexts.push(context)
  context.baseUrl = `${pathToFileURL(directory).href}/`
  await context.plugin(Loader)
  class PublicQuoteFixture extends Service {
    constructor(ctx: Context) { super(ctx, 'tradingMarket') }
    async executionQuote({ symbol }: { symbol: string }): Promise<ExecutionQuote> { return readQuote(symbol) }
  }
  context.loader.builtins['public-paper-quote'] = PublicQuoteFixture
  context.loader.builtins['paper-ledger'] = PaperTrading
  context.loader.builtins['test-http'] = HttpServer
  context.loader.builtins['paper-http'] = PaperHttp
  await context.loader.create({ name: 'cordis:public-paper-quote' })
  await context.loader.create({ name: 'cordis:test-http', config: { host: '127.0.0.1', port: 0 } })
  await context.loader.create({ name: 'cordis:paper-ledger', config: {
    databasePath: join(directory, 'paper.sqlite'), updateIntervalMs: 2_147_483_647, quoteMaxAgeMs: 5000,
    makerFeeRate: '0.001', takerFeeRate: '0.002', maxLeverage: 20, maxPositions: 10,
    maxOpenOrders: 10, snapshotHistoryLimit: 100, maxRecords: 1000,
  } })
  await context.loader.await()
  const address = `http://127.0.0.1:${String(context.webServer.port)}`
  const apiTokenPath = join(directory, 'private', 'api-token')
  await context.loader.create({ name: 'cordis:paper-http', config: {
    allowedOrigin: address, apiTokenPath, requestTimeoutMs: 5000,
  } })
  await context.loader.await()
  const token = (await readFile(apiTokenPath, 'utf8')).trim()
  return { context, directory, address, token }
}

type RunningComposition = Awaited<ReturnType<typeof boot>>

async function command(app: RunningComposition, value: PaperCommand) {
  const response = await fetch(`${app.address}/api/paper/commands`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${app.token}` }, body: JSON.stringify(value) })
  const raw: unknown = await response.json()
  expect(response.status, JSON.stringify(raw)).toBe(200)
  return parsePaperReceipt(raw)
}

async function snapshot(app: RunningComposition) {
  const response = await fetch(`${app.address}/api/paper/snapshot`)
  const raw: unknown = await response.json()
  expect(response.status, JSON.stringify(raw)).toBe(200)
  return { raw, value: decodePaperSnapshot(raw) }
}

function create(asset: PaperAsset): PaperCommand {
  return { operation: 'create-account', requestId: requestId('create-account'), name: '跨层验收账户', initialCapital: '1000', asset }
}

function order(asset: PaperAsset): PaperCommand {
  return { operation: 'place-order', requestId: requestId('open-position'), product: 'usdm', symbol: `BTC${asset}`,
    side: 'long', type: 'market', quantity: '2', leverage: 10 }
}

describe('真实模拟账本与独立网页跨层组合', () => {
  it('冷会话头与团队roster经真实目录插件投影历史UUID，HTTP读取不激活智能体', async () => {
    const app = await boot(() => quote('USDT'))
    const childId = SessionId('b4456c51-ae9e-42ad-ae19-6606e711d47e')
    const parentId = SessionId('cold-team-root')
    const owner: PaperActor = { kind: 'agent', id: brandString<PaperActorId>(`agent:${childId}`), name: childId,
      sessionId: childId, agentId: childId, callId: 'historical-call', rootCallId: 'historical-root-call' }
    const signal = new AbortController().signal
    await app.context.paperTrading.execute(create('USDT'), owner, signal)
    const receipt = await app.context.paperTrading.execute(order('USDT'), owner, signal)
    await app.context.paperTrading.recordDecision({ requestId: requestId('cold-decision'), roundId: brandString<PaperDecisionRoundId>('cold-round'),
      symbol: 'BTCUSDT', action: 'open-long', status: 'executed', orderId: receipt.recordId,
      summary: '真实决策', reasoning: '保留归属', dataAt: 1 }, owner, signal)
    const activate = vi.fn(() => { throw new Error('冷名称读取不得唤醒智能体或读取消息。') })
    const stat = vi.fn(async (id: SessionId, options: { signal?: AbortSignal } = {}) => {
      options.signal?.throwIfAborted()
      return id === childId ? { header: { ...Session.create(childId).header, parentSession: parentId },
        revision: SessionPersistenceRevision('cold-fixture') } : undefined
    })
    const projections = vi.fn(async ({ sessionId }: { sessionId: SessionId }, active: AbortSignal) => {
      active.throwIfAborted()
      return sessionId === parentId ? { kind: 'sequenced', asOfSeq: SessionSeq(2), values: { agentTeam: {
        members: [{ id: parentId, name: 'lead', role: 'lead', phase: 'active' },
          { id: childId, name: 'eth', role: 'teammate', phase: 'active' }], tasks: [],
      } } } : null
    })
    class ColdSessions extends Service {
      constructor(ctx: Context) { super(ctx, 'sessionController') }
      projections = projections
      resolveAgent = activate
      create = activate
    }
    class ColdHeaders extends Service {
      constructor(ctx: Context) { super(ctx, 'sessionPersistence') }
      stat = stat
      open = activate
      create = activate
    }
    app.context.loader.builtins['cold-sessions'] = ColdSessions
    app.context.loader.builtins['cold-headers'] = ColdHeaders
    app.context.loader.builtins['paper-actor-names'] = PaperActorNames
    await app.context.loader.create({ name: 'cordis:cold-sessions' })
    await app.context.loader.create({ name: 'cordis:cold-headers' })
    await app.context.loader.create({ name: 'cordis:paper-actor-names' })
    await app.context.loader.await()
    const named = await (await fetch(`${app.address}/api/paper/snapshot`)).json() as PaperSnapshot
    expect(named.positions[0]?.actor).toEqual({ ...owner, name: 'eth' })
    expect(named.orders[0]?.actor).toEqual({ ...owner, name: 'eth' })
    expect(named.trades[0]?.actor).toEqual({ ...owner, name: 'eth' })
    const decisions = await (await fetch(`${app.address}/api/paper/decisions?limit=20`)).json() as PaperDecisionsPage
    expect(decisions.records[0]?.actor).toEqual({ ...owner, name: 'eth' })
    expect(decisions.records[0]?.order?.actor).toEqual({ ...owner, name: 'eth' })
    const records = await (await fetch(`${app.address}/api/paper/records?kind=orders&limit=20`)).json() as PaperRecordsPage
    expect(records.records[0]).toMatchObject({ actor: { ...owner, name: 'eth' } })
    expect(stat).toHaveBeenCalledTimes(3)
    expect(projections.mock.calls.map(([request]) => request.sessionId)).toEqual([parentId, parentId, parentId])
    expect(activate).not.toHaveBeenCalled()
    expect((await app.context.paperTrading.snapshot(signal)).positions[0]?.actor).toEqual(owner)
  })

  it('HTTP名称目录覆盖历史与新主体的每处身份，读取保持SQLite及原始工具结果逐字不变', async () => {
    const app = await boot(() => quote('USDT'))
    const trading = app.context.paperTrading
    const active = new AbortController().signal
    const historical: PaperActor = { kind: 'agent', id: brandString<PaperActorId>('agent:8beacb36-30bd-42a1-b62f-c10efdc19a54'),
      name: '8beacb36-30bd-42a1-b62f-c10efdc19a54', sessionId: '8beacb36-30bd-42a1-b62f-c10efdc19a54',
      agentId: '8beacb36-30bd-42a1-b62f-c10efdc19a54', callId: 'open-call', rootCallId: 'root-call' }
    const teammate: PaperActor = { kind: 'agent', id: brandString<PaperActorId>('agent:second'), name: '旧成员名称', sessionId: 'second' }
    const human: PaperActor = { kind: 'human', id: brandString<PaperActorId>('browser:local'), name: '本地用户' }
    const missing: PaperActor = { kind: 'agent', id: brandString<PaperActorId>('agent:missing'), name: '已归档成员', sessionId: 'missing' }
    await trading.execute(create('USDT'), human, active)
    const opened = await trading.execute(order('USDT'), historical, active)
    await trading.execute({ ...order('USDT'), requestId: requestId('add-by-second'), quantity: '1' }, teammate, active)
    await trading.execute({ operation: 'close-position', requestId: requestId('close-by-user'),
      positionId: (await trading.snapshot(active)).positions[0]!.id }, human, active)
    await trading.execute({ ...order('USDT'), requestId: requestId('new-cycle') }, historical, active)
    await trading.execute({ operation: 'close-position', requestId: requestId('close-by-teammate'),
      positionId: (await trading.snapshot(active)).positions[0]!.id }, teammate, active)
    await trading.execute({ ...order('USDT'), requestId: requestId('final-cycle') }, historical, active)
    for (const [index, actor] of [historical, teammate, missing].entries()) {
      await trading.recordDecision({ requestId: requestId(`decision:${index}`), roundId: brandString<PaperDecisionRoundId>('round:1'),
        symbol: 'BTCUSDT', action: index === 0 ? 'open-long' : 'hold', status: index === 0 ? 'executed' : 'skipped',
        summary: '保留真实摘要', reasoning: '保留真实理由', dataAt: 1, ...(index === 0 ? { orderId: opened.recordId } : {}) }, actor, active)
    }
    const fixtureRepository = await PaperRepository.open(join(app.directory, 'paper.sqlite'))
    fixtureRepository.update(state => ({ ...state, risk: [{ id: brandString<PaperRecordId>('paper-risk-fixture'),
      severity: 'warning', symbol: 'BTCUSDT', condition: '历史风险提示', result: '保留原结果', occurredAt: 1, actor: historical }] }))
    fixtureRepository.close()
    const original = await trading.snapshot(active)
    const originalDecisions = await trading.decisions({ limit: 20 })
    const before = await Promise.all([readFile(join(app.directory, 'paper.sqlite')), readFile(join(app.directory, 'paper.sqlite-wal'))])
    expect(await (await fetch(`${app.address}/api/paper/snapshot`)).json()).toEqual(original)
    const resolver = vi.fn(async (_actors: readonly PaperActor[], signal: AbortSignal) => {
      signal.throwIfAborted()
      return new Map([[historical.id, 'eth'], [teammate.id, 'eth'], [human.id, '不可覆盖用户']])
    })
    const directory = await app.context.plugin((scope) => {
      scope.effect(() => trading.registerActorNameResolver(resolver), '测试HTTP名称目录')
    })
    const response = await fetch(`${app.address}/api/paper/snapshot`)
    expect(response.status).toBe(200)
    const named = await response.json() as PaperSnapshot
    const rename = (actor: PaperActor): PaperActor => actor.kind === 'agent' && actor.id !== missing.id ? { ...actor, name: 'eth' } : actor
    expect(named).toEqual({ ...original, positions: original.positions.map(row => ({ ...row, actor: rename(row.actor) })),
      orders: original.orders.map(row => ({ ...row, actor: rename(row.actor) })),
      trades: original.trades.map(row => ({ ...row, actor: rename(row.actor) })),
      closedTrades: original.closedTrades.map(row => ({ ...row, actor: rename(row.actor),
        closeActor: rename(row.closeActor), actors: row.actors.map(rename) })),
      risk: original.risk.map(row => ({ ...row, actor: rename(row.actor) })) })
    expect(resolver).toHaveBeenCalledTimes(1)
    expect(resolver.mock.calls[0]?.[0]).toEqual([...original.positions.map(row => row.actor), ...original.orders.map(row => row.actor),
      ...original.trades.map(row => row.actor), ...original.closedTrades.flatMap(row => [row.actor, row.closeActor, ...row.actors]),
      ...original.risk.map(row => row.actor)])
    for (const kind of ['orders', 'trades', 'ledger', 'risk', 'equity'] as const) {
      const raw = await trading.records({ kind, limit: 20 })
      const callsBefore = resolver.mock.calls.length
      const page = await (await fetch(`${app.address}/api/paper/records?kind=${kind}&limit=20`)).json() as PaperRecordsPage
      expect(page).toEqual({ ...raw, records: raw.records.map(row => 'actor' in row ? { ...row, actor: rename(row.actor) } : row) })
      expect(resolver).toHaveBeenCalledTimes(callsBefore + 1)
      expect(resolver.mock.calls.at(-1)?.[0]).toEqual(raw.records.flatMap(row => 'actor' in row ? [row.actor] : []))
    }
    const callsBeforeDecisions = resolver.mock.calls.length
    const page = await (await fetch(`${app.address}/api/paper/decisions?limit=20`)).json() as PaperDecisionsPage
    expect(page).toEqual({ ...originalDecisions, records: originalDecisions.records.map(row => ({ ...row, actor: rename(row.actor),
      order: row.order === null ? null : { ...row.order, actor: rename(row.order.actor) } })) })
    expect(page.records.map(row => row.actor.id)).toEqual(originalDecisions.records.map(row => row.actor.id))
    expect(resolver).toHaveBeenCalledTimes(callsBeforeDecisions + 1)
    expect(resolver.mock.calls.at(-1)?.[0]).toEqual(originalDecisions.records.flatMap(row =>
      row.order === null ? [row.actor] : [row.actor, row.order.actor]))
    expect(resolver).toHaveBeenCalledTimes(7)
    expect(await trading.snapshot(active)).toEqual(original)
    expect(await trading.decisions({ limit: 20 })).toEqual(originalDecisions)
    expect(await Promise.all([readFile(join(app.directory, 'paper.sqlite')), readFile(join(app.directory, 'paper.sqlite-wal'))])).toEqual(before)
    await directory.dispose()
    expect(await (await fetch(`${app.address}/api/paper/snapshot`)).json()).toEqual(original)
  })

  it('网页只在持仓全部结束后显示完整周期净盈亏，原始成交与重启恢复保持一致', async () => {
    let prices: readonly [string, string, string] = ['101', '99', '100']
    const app = await boot(() => quote('USDT', ...prices))
    await command(app, create('USDT'))
    await command(app, order('USDT'))
    const opened = await snapshot(app)
    expect(opened.value.positions).toHaveLength(1)
    expect(opened.value.closedTrades).toEqual([])
    prices = ['111', '110', '110']
    const positionId = brandString<PaperRecordId>(opened.value.positions[0]!.id)
    await command(app, { operation: 'close-position', requestId: requestId('cycle-partial'), positionId, quantity: '0.5' })
    const partial = await snapshot(app)
    expect(partial.value.positions[0]?.quantity).toBe(1.5)
    expect(partial.value.trades).toHaveLength(2)
    expect(partial.value.closedTrades).toEqual([])
    prices = ['91', '90', '90']
    const finished = await command(app, { operation: 'close-position', requestId: requestId('cycle-finish'), positionId })
    const closed = await snapshot(app)
    expect(closed.value.positions).toEqual([])
    expect(closed.value.trades).toHaveLength(3)
    expect(closed.value.closedTrades).toHaveLength(1)
    expect(closed.raw).toMatchObject({ closedTrades: [{ orderId: finished.recordId, quantity: '2', entryPrice: '101',
      exitPrice: '95', amount: '190', fee: '0.784', realizedPnl: '-12', netPnl: '-12.784' }] })
    expect(closed.value.closedTrades[0]).toMatchObject({ orderId: finished.recordId, quantity: 2, entryPrice: 101,
      exitPrice: 95, amount: 190, fee: 0.784, realizedPnl: -12, netPnl: -12.784,
      quantityAsset: 'BTC', priceAsset: 'USDT', pnlAsset: 'USDT', actor: { kind: 'agent', name: '外部API客户端' },
      closeActor: { kind: 'agent', name: '外部API客户端' } })
    expect(closed.value.account?.balance).toBe(987.216)
    const records = await fetch(`${app.address}/api/paper/records?kind=trades&limit=20`)
    expect(records.status).toBe(200)
    expect(await records.json()).toMatchObject({ kind: 'trades', records: [
      { effect: 'open' }, { effect: 'close' }, { effect: 'close' },
    ] })
    await app.context.fiber.dispose()
    const restoredApp = await boot(() => quote('USDT', ...prices), app.directory)
    const restored = await snapshot(restoredApp)
    expect(restored.value.closedTrades).toEqual(closed.value.closedTrades)
    expect(restored.value.trades).toEqual(closed.value.trades)
    expect(restored.value.account).toEqual(closed.value.account)
  })

  it.each(['USDT', 'USDC'] as const)('%s账户创建、幂等开仓、部分平仓及撤单保持资金和展示单位一致', async (asset) => {
    let prices: readonly [string, string, string] = ['101', '99', '100']
    const readQuote = vi.fn((symbol: string) => {
      expect(symbol).toBe(`BTC${asset}`)
      return quote(asset, ...prices)
    })
    const app = await boot(readQuote)
    expect((await snapshot(app)).value.account).toBeNull()
    expect(await command(app, create(asset))).toMatchObject({ status: 'created', replayed: false })
    const placed = await command(app, order(asset))
    expect(placed).toMatchObject({ status: 'filled', replayed: false })
    expect(await command(app, order(asset))).toEqual({ ...placed, replayed: true })
    expect(readQuote).toHaveBeenCalledTimes(1)
    const opened = await snapshot(app)
    expect(opened.raw).toMatchObject({ account: { asset, balance: '999.596', margin: '20.2', equity: '997.596' } })
    expect(opened.value.account).toMatchObject({ asset, balance: 999.596, margin: 20.2, equity: 997.596 })
    expect(opened.value.positions).toHaveLength(1)
    expect(opened.value.trades).toHaveLength(1)
    const position = opened.value.positions[0]!
    expect(position).toMatchObject({ symbol: `BTC${asset}`, quantity: 2, quantityAsset: 'BTC', priceAsset: asset,
      marginAsset: asset, pnlAsset: asset, side: 'long', actor: { kind: 'agent', name: '外部API客户端' } })
    prices = ['111', '110', '110']
    await command(app, { operation: 'close-position', requestId: requestId('partial-close'), positionId: brandString<PaperRecordId>(position.id), quantity: '0.5' })
    const partiallyClosed = await snapshot(app)
    expect(partiallyClosed.value.account).toMatchObject({ balance: 1003.986, margin: 15.15, unrealizedPnl: 13.5,
      equity: 1017.486, available: 1002.336, realizedPnl: 4.5, fees: 0.514 })
    expect(partiallyClosed.value.positions[0]).toMatchObject({ quantity: 1.5, margin: 15.15 })
    expect(partiallyClosed.value.trades).toMatchObject([
      { side: 'long', quantity: 2, price: 101, amount: 202, fee: 0.404, quantityAsset: 'BTC', priceAsset: asset, amountAsset: asset, feeAsset: asset },
      { side: 'long', quantity: 0.5, price: 110, amount: 55, fee: 0.11, quantityAsset: 'BTC', priceAsset: asset, amountAsset: asset, feeAsset: asset },
    ])
    expect(partiallyClosed.value.ledger).toMatchObject([
      { type: 'initial', amount: 1000, asset }, { type: 'fee', amount: -0.404, asset },
      { type: 'realized', amount: 4.5, asset }, { type: 'fee', amount: -0.11, asset },
    ])
    const resting = await command(app, { operation: 'place-order', requestId: requestId('resting-limit'), product: 'usdm',
      symbol: `BTC${asset}`, side: 'long', type: 'limit', quantity: '0.1', price: '95', leverage: 10 })
    expect(resting.status).toBe('new')
    expect((await snapshot(app)).value.account?.frozen).toBe(0.9595)
    expect(await command(app, { operation: 'cancel-order', requestId: requestId('cancel-limit'), orderId: resting.recordId })).toMatchObject({ status: 'cancelled' })
    const cancelled = await snapshot(app)
    expect(cancelled.value.account).toMatchObject({ balance: 1003.986, available: 1002.336, frozen: 0 })
    expect(cancelled.value.orders).toMatchObject([{ status: 'filled' }, { status: 'filled' }, { status: 'cancelled' }])
    expect(cancelled.value.trades).toHaveLength(2)
    expect(readQuote).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(cancelled.raw)).not.toMatch(/entryNotional|entryFees|markObservedAt|reservedMargin|reservedFee/)
  })

  it('重启真实SQLite账本和HTTP载体后恢复持仓，重试同一请求不重新采样或成交', async () => {
    const first = await boot(() => quote('USDT'))
    await command(first, create('USDT'))
    const receipt = await command(first, order('USDT'))
    const before = (await snapshot(first)).value
    await first.context.fiber.dispose()
    const readQuote = vi.fn(() => quote('USDT'))
    const second = await boot(readQuote, first.directory)
    expect(second.token).toBe(first.token)
    expect(await command(second, order('USDT'))).toEqual({ ...receipt, replayed: true })
    const restored = (await snapshot(second)).value
    expect(restored.account).toEqual(before.account)
    expect(restored.positions).toEqual(before.positions)
    expect(restored.orders).toEqual(before.orders)
    expect(restored.trades).toEqual(before.trades)
    expect(restored.ledger).toEqual(before.ledger)
    expect(readQuote).not.toHaveBeenCalled()
  })
})
