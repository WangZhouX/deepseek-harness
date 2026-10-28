/** 名称目录插件的只读Session投影解析和Loader组合生命周期。 */
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { brandString } from '@deepseek-ai/dsh-brand'
import PaperTrading from '@deepseek-ai/dsh-host-paper-trading'
import type { PaperActor, PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import type { SessionProjectionsValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const contexts: Context[] = []
const directories: string[] = []
const actor = (id: string, sessionId?: string): PaperActor => ({
  kind: 'agent', id: brandString<PaperActorId>(`agent:${id}`), name: `存储名称:${id}`, agentId: `执行身份:${id}`,
  ...(sessionId === undefined ? {} : { sessionId }),
})
const sequenced = (values: object): object => ({ kind: 'sequenced', asOfSeq: 4, values })
const member = (id: string, name: string, role = 'teammate', phase = 'active'): object => ({ id, name, role, phase })
const metadata = (id: string, parentSession?: unknown): object => ({ header: {
  version: 4, id, createdAt: 0, isSeeded: false, ...(parentSession === undefined ? {} : { parentSession }),
}, revision: `测试修订:${id}` })

function delayedProjection(value: unknown): value is (signal: AbortSignal) => Promise<unknown> {
  return typeof value === 'function'
}

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function load(projections = new Map<string, unknown>(), headers?: Map<string, unknown>) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-actor-names-'))
  directories.push(directory)
  const context = new Context()
  contexts.push(context)
  context.baseUrl = pathToFileURL(directory).href + '/'
  const read = vi.fn(async (request: { sessionId: SessionId }, signal: AbortSignal): Promise<SessionProjectionsValue> => {
    signal.throwIfAborted()
    const input = projections.get(request.sessionId)
    if (input instanceof Error) throw input
    const value: unknown = delayedProjection(input) ? await input(signal) : input ?? null
    return value as SessionProjectionsValue
  })
  const activate = vi.fn(() => { throw new Error('名称读取不得激活或创建智能体。') })
  const readQuote = vi.fn(() => { throw new Error('名称读取不得请求行情。') })
  const stored = headers ?? new Map([...projections.keys()].map(id => [id, metadata(id)]))
  const stat = vi.fn(async (id: SessionId, options?: { signal?: AbortSignal }): Promise<SessionPersistenceSnapshot | undefined> => {
    options?.signal?.throwIfAborted()
    const input = stored.get(id)
    if (input instanceof Error) throw input
    return input as SessionPersistenceSnapshot | undefined
  })
  class FixtureSessions extends Service {
    constructor(ctx: Context) { super(ctx, 'sessionController') }
    projections = read
    resolveAgent = activate
    create = activate
  }
  class FixtureMarket extends Service {
    constructor(ctx: Context) { super(ctx, 'tradingMarket') }
    executionQuote = readQuote
  }
  class FixturePersistence extends Service {
    constructor(ctx: Context) { super(ctx, 'sessionPersistence') }
    stat = stat
    inspect = activate
    open = activate
    create = activate
  }
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['projection-fixture'] = FixtureSessions
  context.loader.builtins['market-fixture'] = FixtureMarket
  context.loader.builtins['persistence-fixture'] = FixturePersistence
  context.loader.builtins['paper-trading'] = PaperTrading
  context.loader.builtins['paper-actor-names'] = await import('../src/paper-actor-names.ts')
  const configPath = join(directory, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:projection-fixture'", "- name: 'cordis:persistence-fixture'", "- name: 'cordis:market-fixture'", "- name: 'cordis:paper-trading'", '  config:',
    "    databasePath: ':memory:'", '    updateIntervalMs: 2147483647', '    quoteMaxAgeMs: 5000',
    "    makerFeeRate: '0'", "    takerFeeRate: '0'", '    maxLeverage: 10', '    maxPositions: 10',
    '    maxOpenOrders: 10', '    snapshotHistoryLimit: 10', '    maxRecords: 100', '',
  ].join('\n'))
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  const id = await context.loader.create({ name: 'cordis:paper-actor-names' })
  await context.loader.await()
  const entry = context.loader.resolve(id)
  expect(entry.fiber?.state).toBe(FiberState.ACTIVE)
  return { context, entry, projections, headers: stored, read, stat, activate, readQuote }
}

describe('模拟账本主体名称目录', () => {
  it('以正式函数插件导出并声明三个稳定服务依赖', async () => {
    const plugin = await import('../src/paper-actor-names.ts')
    expect(plugin).toMatchObject({
      name: 'paper-actor-names', inject: ['paperTrading', 'sessionController', 'sessionPersistence'],
    })
    expect(typeof plugin.apply).toBe('function')
  })

  it('真实Loader组合按子会话和父roster精确返回eth、sol与lead，同批次父读取去重', async () => {
    const eth = actor('不透明执行者甲', 'child-eth')
    const sol = actor('不透明执行者乙', 'child-sol')
    const lead = actor('不透明主会话', 'root')
    const { context, read, stat, activate, readQuote } = await load(new Map([
      ['root', sequenced({ title: '团队会话标题', agentTeam: { members: [
        member('root', 'lead', 'lead'), member('child-eth', 'eth'), member('child-sol', 'sol', 'teammate', 'failed'),
      ], tasks: [] } })],
    ]), new Map([['child-eth', metadata('child-eth', 'root')], ['child-sol', metadata('child-sol', 'root')], ['root', metadata('root')]]))
    const signal = new AbortController().signal
    expect(await context.paperTrading.resolveActorNames([eth, sol, { ...eth }, lead], signal)).toEqual(new Map([
      [eth.id, 'eth'], [sol.id, 'sol'], [lead.id, 'lead'],
    ]))
    expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['root'])
    expect(stat.mock.calls.map(([id]) => id).sort()).toEqual(['child-eth', 'child-sol', 'root'])
    expect(read.mock.calls.every(([, active]) => active instanceof AbortSignal && !active.aborted)).toBe(true)
    expect(activate).not.toHaveBeenCalled()
    expect(readQuote).not.toHaveBeenCalled()
  })

  it('普通会话使用真实标题，无会话或缺失会话保留存储名称，人工主体不参与读取', async () => {
    const titled = actor('普通执行者', 'ordinary')
    const absent = actor('已删会话', 'missing')
    const noSession = actor('没有会话')
    const human: PaperActor = { kind: 'human', id: brandString<PaperActorId>('human:one'), name: '人工操作员', sessionId: 'human-session' }
    const { context, read } = await load(new Map([['ordinary', sequenced({ title: '真实策略名称' })]]))
    expect(await context.paperTrading.resolveActorNames([titled, absent, noSession, human], new AbortController().signal))
      .toEqual(new Map([[titled.id, '真实策略名称']]))
    expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['ordinary'])
    expect([titled.name, absent.name, noSession.name, human.name]).toEqual([
      '存储名称:普通执行者', '存储名称:已删会话', '存储名称:没有会话', '人工操作员',
    ])
  })

  it('插件卸载移除名称目录，重新加载后读取最新投影且不跨批次缓存', async () => {
    const owner = actor('历史主体', 'ordinary')
    const { context, projections, entry, read } = await load(new Map([['ordinary', sequenced({ title: '旧标题' })]]))
    const signal = new AbortController().signal
    expect(await context.paperTrading.resolveActorNames([owner], signal)).toEqual(new Map([[owner.id, '旧标题']]))
    projections.set('ordinary', sequenced({ title: '新标题' }))
    expect(await context.paperTrading.resolveActorNames([owner], signal)).toEqual(new Map([[owner.id, '新标题']]))
    await entry.fiber?.dispose()
    expect(await context.paperTrading.resolveActorNames([owner], signal)).toEqual(new Map())
    const id = await context.loader.create({ name: 'cordis:paper-actor-names' })
    await context.loader.await()
    expect(context.loader.resolve(id).fiber?.state).toBe(FiberState.ACTIVE)
    expect(await context.paperTrading.resolveActorNames([owner], signal)).toEqual(new Map([[owner.id, '新标题']]))
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('sessionId优先且缺失不绕过，只有未保存sessionId时才使用真实agentId', async () => {
    const old = { ...actor('旧主体'), agentId: 'actual-agent' }
    const absent = { ...actor('已删主体', 'missing-session'), agentId: 'actual-agent' }
    const invalid = { ...actor('无效会话', ''), agentId: 'actual-agent' }
    const identityless: PaperActor = { kind: 'agent', id: brandString<PaperActorId>('agent:no-identity'), name: '历史名称' }
    const { context, stat, read } = await load(new Map([['actual-agent', sequenced({ title: '旧版真实名称' })]]))
    expect(await context.paperTrading.resolveActorNames([old, absent, invalid, identityless], new AbortController().signal))
      .toEqual(new Map([[old.id, '旧版真实名称']]))
    expect(stat.mock.calls.map(([id]) => id).sort()).toEqual(['actual-agent', 'missing-session'])
    expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['actual-agent'])
  })

  it('父会话缺失时保留存储名称，不把child标签或看似合约的名称当团队身份', async () => {
    const missing = actor('BTCUSDT', 'child')
    const { context, read } = await load(new Map([
      ['child', sequenced({ title: 'BTC', subagent: { label: 'eth', parentSessionId: '伪父会话' } })],
    ]), new Map([['child', metadata('child', 'missing-parent')]]))
    expect(await context.paperTrading.resolveActorNames([missing], new AbortController().signal)).toEqual(new Map())
    expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['missing-parent'])
  })

  it('父会话没有Team投影时，普通子会话使用自己的真实标题', async () => {
    const owner = actor('普通子代理', 'child')
    const { context, read } = await load(new Map([
      ['parent', sequenced({ title: '父会话' })],
      ['child', sequenced({ title: '独立研究员', subagent: { label: '错误标签' } })],
    ]), new Map([['child', metadata('child', 'parent')]]))
    expect(await context.paperTrading.resolveActorNames([owner], new AbortController().signal))
      .toEqual(new Map([[owner.id, '独立研究员']]))
    expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['parent', 'child'])
  })

  it.each([null, {}, { members: [] }, { members: [member('other-child', 'eth')] }].map(value => [value]))(
    '父会话存在Team投影却没有精确有效成员时保留存储名称：%j', async (agentTeam) => {
      const owner = actor('非成员', 'child')
      const { context, read } = await load(new Map([
        ['parent', sequenced({ agentTeam })], ['child', sequenced({ title: '会误认成成员名的旧标题' })],
      ]), new Map([['child', metadata('child', 'parent')]]))
      expect(await context.paperTrading.resolveActorNames([owner], new AbortController().signal)).toEqual(new Map())
      expect(read.mock.calls.map(([request]) => request.sessionId)).toEqual(['parent'])
    },
  )

  it.each([
    null, { kind: 'migration-required', values: { title: '旧缓存' } }, sequenced({}), sequenced({ title: null }),
  ].map(value => [value]))('缺失、迁移提示或缺少真实标题时保留存储名称：%j', async (projection) => {
    const owner = actor('普通主体', 'ordinary')
    const { context } = await load(new Map([['ordinary', projection]]))
    expect(await context.paperTrading.resolveActorNames([owner], new AbortController().signal)).toEqual(new Map())
  })

  it.each([
    [member('child', 'eth', 'teammate', 'inactive')],
    [{ id: 'child', name: 'eth', role: 'teammate' }],
    [{ id: 'child', name: 'eth', phase: 'active' }],
    [{ id: 'child', name: 7, role: 'teammate', phase: 'active' }],
    [member('child', '   ')], [member('child-prefix', 'eth')],
    [member('child', 'eth', 'lead')], [member('child', 'eth'), member('child', 'sol')],
    null, { id: 'child', name: 'eth' },
  ].map(value => [value]))('动态roster必须有精确且唯一的成员身份、角色、阶段与名称：%j', async (members) => {
    const owner = actor('当前主体', 'child')
    const { context } = await load(new Map([
      ['parent', sequenced({ agentTeam: { members, tasks: [] } })],
    ]), new Map([['child', metadata('child', 'parent')]]))
    expect(await context.paperTrading.resolveActorNames([owner], new AbortController().signal)).toEqual(new Map())
  })

  it('格式、存储和投影错误原样向调用者报告', async () => {
    const owner = actor('缺失主体', 'absent')
    const { context, headers, projections } = await load()
    expect(await context.paperTrading.resolveActorNames([owner], new AbortController().signal)).toEqual(new Map())
    const failure = new Error('会话存储格式损坏。')
    headers.set('absent', failure)
    await expect(context.paperTrading.resolveActorNames([owner], new AbortController().signal)).rejects.toBe(failure)
    headers.set('absent', metadata('absent'))
    projections.set('absent', failure)
    await expect(context.paperTrading.resolveActorNames([owner], new AbortController().signal)).rejects.toBe(failure)
  })

  it('取消信号贯穿头和投影读取，取消后不会返回迟到的名称', async () => {
    const owner = actor('可取消主体', 'ordinary')
    const started = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<unknown>()
    const { context, stat, read } = await load(new Map([['ordinary', async (signal: AbortSignal) => {
      started.resolve(signal)
      return release.promise
    }]]))
    const cancellation = new AbortController()
    const work = context.paperTrading.resolveActorNames([owner], cancellation.signal)
    const active = await started.promise
    expect(stat.mock.calls[0]?.[1]?.signal).toBe(active)
    expect(read.mock.calls[0]?.[1]).toBe(active)
    const stopped = new Error('停止名称读取。')
    cancellation.abort(stopped)
    expect(active.aborted).toBe(true)
    release.resolve(sequenced({ title: '迟到名称' }))
    await expect(work).rejects.toBe(stopped)
    const before = stat.mock.calls.length
    await expect(context.paperTrading.resolveActorNames([owner], cancellation.signal)).rejects.toBe(stopped)
    expect(stat).toHaveBeenCalledTimes(before)
  })
})
