/** 真实Loader与HTTP组合模拟账本载体，账户服务只替换为受控测试提供者。 */
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PaperActor, PaperActorId, PaperCommand, PaperDecisionId, PaperDecisionRoundId, PaperReceipt, PaperRecordId,
  PaperRequestId, PaperRecordsPage, PaperRecordsQuery,
  PaperDecisionsPage, PaperDecisionsQuery, PaperSnapshot } from '@deepseek-ai/dsh-host-paper-trading/types'
import { EngineError, PaperDecisionError, PaperRepositoryError, PaperTradingError } from '@deepseek-ai/dsh-host-paper-trading'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { request } from 'node:http'
import type { ClientRequest } from 'node:http'
import { setImmediate as nextEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as PaperHttp from '../src/paper-http.ts'

const contexts: Context[] = []
const directories: string[] = []
const calls: { command: PaperCommand; actor: PaperActor; signal: AbortSignal }[] = []
const snapshots: AbortSignal[] = []
const queries: PaperRecordsQuery[] = []
const decisionQueries: PaperDecisionsQuery[] = []
let failure: unknown
let waitForSnapshot: ((signal: AbortSignal) => Promise<PaperSnapshot>) | undefined
let waitForDecisions: (() => Promise<PaperDecisionsPage>) | undefined
const decisions: PaperDecisionsPage = { records: [{ id: brandString<PaperDecisionId>('decision-8'),
  requestId: brandString<PaperRequestId>('decision-request'), roundId: brandString<PaperDecisionRoundId>('round-1'),
  symbol: 'BTCUSDT', action: 'hold', status: 'skipped', summary: '等待确认', reasoning: '尚未满足入场条件。',
  dataAt: 1, occurredAt: 2, actor: { kind: 'agent', id: brandString<PaperActorId>('agent:one'), name: '策略智能体' },
  order: null }], nextCursor: '7' }
const snapshot: PaperSnapshot = {
  account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
  meta: { revision: 0, asOf: 1, pricingStatus: 'empty', historyLimit: 2, historyTruncated: false,
    policy: { makerFeeRate: '0', takerFeeRate: '0', maxLeverage: 10, marginModel: 'simplified-cross',
      fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' } },
}
const create = { operation: 'create-account', requestId: 'create-one', name: '模拟账户', initialCapital: '1000', asset: 'USDT' }
const order = { operation: 'place-order', requestId: 'order-one', product: 'usdm', symbol: 'BTCUSDT',
  side: 'long', type: 'market', quantity: '1', leverage: 1 }

class FixturePaper extends Service {
  constructor(ctx: Context) { super(ctx, 'paperTrading') }
  async resolveActorNames(_actors: readonly PaperActor[], signal: AbortSignal): Promise<ReadonlyMap<PaperActorId, string>> {
    signal.throwIfAborted()
    return new Map()
  }
  async snapshot(signal: AbortSignal): Promise<PaperSnapshot> {
    snapshots.push(signal)
    if (failure !== undefined) throw failure
    return waitForSnapshot === undefined ? snapshot : waitForSnapshot(signal)
  }
  async records(query: PaperRecordsQuery): Promise<PaperRecordsPage> {
    queries.push(query)
    if (failure !== undefined) throw failure
    return { kind: query.kind, records: [], nextCursor: null, revision: 0 }
  }
  async decisions(query: PaperDecisionsQuery): Promise<PaperDecisionsPage> {
    decisionQueries.push(query)
    if (failure !== undefined) throw failure
    return waitForDecisions === undefined ? decisions : waitForDecisions()
  }
  async execute(command: PaperCommand, actor: PaperActor, signal: AbortSignal): Promise<PaperReceipt> {
    calls.push({ command, actor, signal })
    if (failure !== undefined) throw failure
    return { operation: command.operation, requestId: command.requestId, recordId: brandString<PaperRecordId>('record-one'),
      revision: 1, status: command.operation === 'create-account' ? 'created' : 'filled', replayed: false }
  }
}

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
  failure = undefined
  waitForSnapshot = undefined
  waitForDecisions = undefined
  calls.length = 0
  snapshots.length = 0
  queries.length = 0
  decisionQueries.length = 0
  vi.restoreAllMocks()
})

async function load(overrides: Record<string, unknown> = {}, tokenPath?: string, before?: (ctx: Context) => void) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-http-'))
  directories.push(directory)
  const context = new Context()
  contexts.push(context)
  context.baseUrl = pathToFileURL(directory).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['paper-provider'] = FixturePaper
  context.loader.builtins['test-http'] = HttpServer
  context.loader.builtins['paper-http'] = PaperHttp
  const configPath = join(directory, 'cordis.yml')
  await writeFile(configPath, ["- name: 'cordis:paper-provider'", "- name: 'cordis:test-http'", '  config:',
    "    host: '127.0.0.1'", '    port: 0', ''].join('\n'))
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  const address = `http://127.0.0.1:${String(context.webServer.port)}`
  const apiTokenPath = tokenPath ?? join(directory, 'private', 'api-token')
  before?.(context)
  const id = await context.loader.create({ name: 'cordis:paper-http', config: {
    allowedOrigin: address, apiTokenPath, requestTimeoutMs: 1000, ...overrides,
  } })
  await context.loader.await()
  const entry = context.loader.resolve(id)
  return { context, address, apiTokenPath, entry }
}

function post(address: string, body: object = create, headers: Record<string, string> = {}) {
  return fetch(`${address}/api/paper/commands`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body) })
}

function raw(address: string, path: string, headers: Record<string, string>, chunks: readonly string[] = [], complete = true) {
  let client: ClientRequest
  const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
    client = request(new URL(path, address), { method: chunks.length === 0 ? 'GET' : 'POST', headers }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (chunk: Buffer) => { parts.push(chunk) })
      res.on('end', () => { resolve({ status: res.statusCode as number, body: Buffer.concat(parts).toString('utf8') }) })
    })
    client.on('error', reject)
    for (const chunk of chunks) client.write(chunk)
    if (complete) client.end()
  })
  return { response, close: () => { client.destroy() } }
}

describe('真实Loader模拟HTTP载体', () => {
  it('GET/HEAD读取真实服务返回，历史分页参数保持显式且不需要Bearer', async () => {
    const { address } = await load()
    const response = await fetch(`${address}/api/paper/snapshot`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(snapshot)
    const head = await fetch(`${address}/api/paper/snapshot`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const records = await fetch(`${address}/api/paper/records?kind=orders&limit=2&cursor=page-one`)
    expect(records.status).toBe(200)
    expect(queries).toEqual([{ kind: 'orders', limit: 2, cursor: 'page-one' }])
    expect(snapshots).toHaveLength(2)
  })

  it('决策GET转交分页筛选并返回服务结果，HEAD没有响应体且不要求Bearer', async () => {
    const { address } = await load()
    const response = await fetch(`${address}/api/paper/decisions?limit=2&cursor=12&symbol=BTCUSDT&actorId=agent:one&roundId=round-1`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(decisions)
    const head = await fetch(`${address}/api/paper/decisions?limit=1&cursor=0`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(decisionQueries).toEqual([
      { limit: 2, cursor: '12', symbol: 'BTCUSDT', actorId: 'agent:one', roundId: 'round-1' },
      { limit: 1, cursor: '0' },
    ])
    expect(calls).toHaveLength(0)
  })

  it('可信浏览器只可免令牌创建账户，其他写入要求Bearer并构造外部API主体', async () => {
    const { address, apiTokenPath } = await load()
    const token = (await readFile(apiTokenPath, 'utf8')).trim()
    expect((await post(address, create, { origin: address })).status).toBe(200)
    expect(calls[0]?.actor).toEqual({ kind: 'human', id: 'browser:local', name: '本地用户' })
    expect((await post(address, order, { origin: address })).status).toBe(401)
    expect((await post(address, order, { authorization: `Bearer ${token}` })).status).toBe(200)
    expect(calls[1]?.actor).toEqual({ kind: 'agent', id: 'api:local', name: '外部API客户端' })
    expect(calls[1]?.command).toMatchObject({ operation: 'place-order', symbol: 'BTCUSDT', quantity: '1' })
    expect((await post(address, create)).status).toBe(401)
    expect((await post(address, create, { authorization: `Bearer ${token}` })).status).toBe(200)
    expect(calls[2]?.actor.kind).toBe('agent')
  })

  it('可信来源和Host限制覆盖读写，接口不发布跨来源允许头', async () => {
    const { address } = await load()
    for (const path of ['/api/paper/snapshot', '/api/paper/records?kind=orders&limit=1', '/api/paper/decisions?limit=1']) {
      const foreign = await fetch(`${address}${path}`, { headers: { origin: 'http://evil.test' } })
      expect(foreign.status).toBe(403)
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull()
      const rebound = await raw(address, path, { host: 'rebound.evil.test' }).response
      expect(rebound.status).toBe(403)
    }
    expect((await post(address, create, { origin: 'null' })).status).toBe(403)
    expect(snapshots).toHaveLength(0)
    expect(decisionQueries).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['/api/paper/snapshot', 'POST', 'GET, HEAD'], ['/api/paper/records', 'POST', 'GET, HEAD'],
    ['/api/paper/decisions', 'POST', 'GET, HEAD'], ['/api/paper/decisions', 'OPTIONS', 'GET, HEAD'],
    ['/api/paper/commands', 'GET', 'POST'], ['/api/paper/commands', 'OPTIONS', 'POST'],
  ])('只接受公开定义的方法 %s %s', async (path, method, allow) => {
    const { address } = await load()
    const response = await fetch(`${address}${path}`, { method })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe(allow)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('')
  })

  it.each(['/api/paper/snapshot?unknown=1', '/api/paper/records?kind=orders',
    '/api/paper/records?kind=orders&limit=1&actor=evil', '/api/paper/records?kind=orders&limit=1&limit=2'])
  ('拒绝未知或缺失查询参数：%s', async (path) => {
    const { address } = await load()
    expect((await fetch(`${address}${path}`)).status).toBe(400)
    expect(queries).toHaveLength(0)
  })

  it.each(['', '?limit=0', '?limit=201', '?limit=1&limit=2', '?limit=1&kind=orders', '?limit=1&cursor=abc',
    '?limit=1&cursor=01', '?limit=1&cursor=9007199254740992', '?limit=1&symbol=btcusdt', '?limit=1&actorId=agent%2Fone', '?limit=1&roundId='])
  ('决策查询在进入服务前拒绝无效参数：%s', async (query) => {
    const { address } = await load()
    const response = await fetch(`${address}/api/paper/decisions${query}`)
    expect(response.status).toBe(400)
    expect(await response.json()).toHaveProperty('error', expect.any(String))
    expect(decisionQueries).toHaveLength(0)
  })

  it('写入不接受查询参数或操作主体覆盖，HEAD历史没有响应体', async () => {
    const { address } = await load()
    const response = await fetch(`${address}/api/paper/commands?token=forbidden`, { method: 'POST',
      headers: { 'content-type': 'application/json', origin: address }, body: JSON.stringify(create) })
    expect(response.status).toBe(400)
    expect((await post(address, { ...create, actor: { kind: 'agent', agentId: 'forged' } }, { origin: address })).status).toBe(400)
    const head = await fetch(`${address}/api/paper/records?kind=orders&limit=1`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(calls).toHaveLength(0)
  })

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'application/json; charset=gbk', 'application/jsonp'])
  ('写入媒体类型须为application/json：%s', async (contentType) => {
    const { address } = await load()
    const response = await post(address, create, { origin: address, 'content-type': contentType })
    expect(response.status).toBe(415)
    expect(calls).toHaveLength(0)
  })

  it('缺失媒体类型和不完整JSON不能进入账本，UTF-8 JSON媒体类型可用', async () => {
    const { address } = await load()
    expect((await fetch(`${address}/api/paper/commands`, { method: 'POST', headers: { origin: address } })).status).toBe(415)
    expect((await fetch(`${address}/api/paper/commands`, { method: 'POST', headers: { origin: address, 'content-type': 'application/json' },
      body: '{broken' })).status).toBe(400)
    expect((await post(address, create, { origin: address, 'content-type': 'application/json; charset=utf-8' })).status).toBe(200)
  })

  it('JSON正文按UTF-8字节限制32768，正好边界接受、超限流式正文拒绝', async () => {
    const { address } = await load()
    const encoded = JSON.stringify(create)
    const exact = `${encoded}${' '.repeat(32768 - Buffer.byteLength(encoded))}`
    expect((await fetch(`${address}/api/paper/commands`, { method: 'POST', headers: { origin: address, 'content-type': 'application/json' },
      body: exact })).status).toBe(200)
    const oversized = raw(address, '/api/paper/commands', { origin: address, 'content-type': 'application/json' }, ['{"name":"', '界'.repeat(11000)])
    expect((await oversized.response).status).toBe(413)
    oversized.close()
    expect(calls).toHaveLength(1)
  })

  it.each([
    [new EngineError('invalid-quantity', '数量无效。'), 400], [new EngineError('quote-stale', '行情过期。'), 503],
    [new EngineError('position-not-found', '持仓不存在。'), 404], [new EngineError('insufficient-funds', '资金不足。'), 409],
    [new PaperRepositoryError('idempotency-conflict', '重复编号内容不同。'), 409],
    [new PaperRepositoryError('database-invalid', '账本损坏。'), 503], [new PaperRepositoryError('closed', '账本关闭。'), 503],
    [new PaperTradingError('invalid-query', '查询无效。'), 400],
  ] as const)('业务错误映射为结构化状态：%s', async (error, status) => {
    const { address } = await load()
    failure = error
    const response = await fetch(`${address}/api/paper/snapshot`)
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ error: error.message, code: error.code })
  })

  it.each([
    ['invalid-decision', '决策记录无效。', 400], ['invalid-query', '决策查询无效。', 400],
    ['order-not-found', '关联委托不存在。', 404], ['order-mismatch', '关联委托不匹配。', 409],
    ['record-capacity', '决策记录已达到容量限制。', 409],
  ] as const)('决策错误保留结构化状态：%s', async (code, message, status) => {
    const { address } = await load()
    const error = new PaperDecisionError(code, message)
    failure = error
    const response = await fetch(`${address}/api/paper/decisions?limit=1`)
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: error.message, code: error.code })
  })

  it.each([false, true])('未知异常隐藏内情，日志也不包含Bearer令牌（非Error=%s）', async (asString) => {
    const { address, apiTokenPath, context } = await load()
    const token = (await readFile(apiTokenPath, 'utf8')).trim()
    const logged = vi.spyOn(context.logger, 'warn')
    failure = asString ? token : new Error(`internal ${token}`)
    const response = await post(address, order, { authorization: `Bearer ${token}` })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: '模拟交易暂时不可用，请稍后重试。' })
    expect(JSON.stringify(logged.mock.calls)).not.toContain(token)
  })

  it('服务尚未收尾时超时已返回408，卸载仍等待迟到操作排空', async () => {
    let release: () => void = () => {}
    waitForSnapshot = () => new Promise((resolve) => { release = () => { resolve(snapshot) } })
    const { address, entry } = await load({ requestTimeoutMs: 50 })
    try {
      const response = await fetch(`${address}/api/paper/snapshot`, { signal: AbortSignal.timeout(2000) })
      expect(response.status).toBe(408)
      expect(snapshots[0]?.aborted).toBe(true)
      let disposed = false
      const disposal = entry.fiber?.dispose().then(() => { disposed = true })
      await nextEventLoop()
      expect(disposed).toBe(false)
      release()
      await disposal
      expect((await fetch(`${address}/api/paper/snapshot`)).status).toBe(404)
    } finally { release() }
  })

  it('决策查询超时返回408，卸载等待迟到读取排空并释放路由', async () => {
    let release: () => void = () => {}
    waitForDecisions = () => new Promise((resolve) => { release = () => { resolve(decisions) } })
    const { address, entry } = await load({ requestTimeoutMs: 50 })
    try {
      const response = await fetch(`${address}/api/paper/decisions?limit=1`, { signal: AbortSignal.timeout(2000) })
      expect(response.status).toBe(408)
      let disposed = false
      const disposal = entry.fiber?.dispose().then(() => { disposed = true })
      await nextEventLoop()
      expect(disposed).toBe(false)
      release()
      await disposal
      expect((await fetch(`${address}/api/paper/decisions?limit=1`)).status).toBe(404)
    } finally { release() }
  })

  it('正文未结束也受完整时限限制，客户端断开取消服务消费者', async () => {
    const { address } = await load({ requestTimeoutMs: 50 })
    const stalled = raw(address, '/api/paper/commands', { origin: address, 'content-type': 'application/json' }, ['{'], false)
    try { expect((await stalled.response).status).toBe(408) } finally { stalled.close() }
    const second = await load()
    let release: () => void = () => {}
    waitForSnapshot = () => new Promise((resolve) => { release = () => { resolve(snapshot) } })
    const controller = new AbortController()
    const pending = fetch(`${second.address}/api/paper/snapshot`, { signal: controller.signal }).catch((error: unknown) => error)
    try {
      await vi.waitFor(() => { expect(snapshots).toHaveLength(1) }, { interval: 5 })
      expect(snapshots[0]?.aborted).toBe(false)
      controller.abort()
      await pending
      await vi.waitFor(() => { expect(snapshots[0]?.aborted).toBe(true) })
    } finally { release() }
  })

  it('插件卸载取消来源并等待排空，所有路由释放可重新注册', async () => {
    let release: () => void = () => {}
    waitForSnapshot = () => new Promise((resolve) => { release = () => { resolve(snapshot) } })
    const { address, context, entry } = await load()
    const pending = fetch(`${address}/api/paper/snapshot`)
    try {
      await vi.waitFor(() => { expect(snapshots).toHaveLength(1) })
      let disposed = false
      const disposal = entry.fiber?.dispose().then(() => { disposed = true })
      await vi.waitFor(() => { expect(snapshots[0]?.aborted).toBe(true) })
      expect((await pending).status).toBe(503)
      expect(disposed).toBe(false)
      release()
      await disposal
      for (const path of ['/api/paper/snapshot', '/api/paper/records', '/api/paper/decisions', '/api/paper/commands']) {
        expect((await fetch(`${address}${path}`)).status).toBe(404)
        const unregister = context.webServer.register({ kind: 'exact', path, handler: (_req, res) => { res.end('replacement') } })
        expect(await (await fetch(`${address}${path}`)).text()).toBe('replacement')
        unregister()
      }
    } finally { release() }
  })

  it('重启载体保留API令牌，坏令牌或配置在发布路由前拒绝', async () => {
    const first = await load()
    const token = await readFile(first.apiTokenPath, 'utf8')
    await first.context.fiber.dispose()
    const second = await load({}, first.apiTokenPath)
    expect(await readFile(second.apiTokenPath, 'utf8')).toBe(token)
    expect((await post(second.address, order, { authorization: `Bearer ${token.trim()}` })).status).toBe(200)
    await second.entry.fiber?.dispose()
    await writeFile(first.apiTokenPath, 'weak-token')
    const invalid = await load({}, first.apiTokenPath)
    expect(invalid.entry.fiber?.state).toBe(FiberState.FAILED)
    expect((await fetch(`${invalid.address}/api/paper/snapshot`)).status).toBe(404)
    expect(await readFile(first.apiTokenPath, 'utf8')).toBe('weak-token')
  })

  it.each([{ allowedOrigin: undefined }, { apiTokenPath: undefined }, { requestTimeoutMs: undefined },
    { requestTimeoutMs: 0 }, { requestTimeoutMs: 1.5 }, { allowedOrigin: 'http://local/path' }])
  ('部署配置缺失或无效时不发布路由：%j', async (config) => {
    const loaded = await load(config)
    expect(loaded.entry.fiber?.state).toBe(FiberState.FAILED)
    expect((await fetch(`${loaded.address}/api/paper/snapshot`)).status).toBe(404)
  })

  it.each(['records', 'decisions'])('注册冲突回滚此前已注册的同插件路由：%s', async (route) => {
    const loaded = await load({}, undefined, (ctx) => {
      ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `/api/paper/${route}`, handler: (_req, res) => { res.end('reserved') } }))
    })
    expect(loaded.entry.fiber?.state).toBe(FiberState.FAILED)
    expect((await fetch(`${loaded.address}/api/paper/snapshot`)).status).toBe(404)
    if (route === 'decisions') expect((await fetch(`${loaded.address}/api/paper/records`)).status).toBe(404)
    expect(await (await fetch(`${loaded.address}/api/paper/${route}`)).text()).toBe('reserved')
  })
})
