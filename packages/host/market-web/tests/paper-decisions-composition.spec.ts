/** 真实Loader、智能体工具、SQLite与HTTP的决策日志验收；仅币安上游替换为本地HTTP。 */
import { afterEach, expect, it } from 'vitest'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import * as PaperHttp from '../src/paper-http.ts'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import PaperTrading from '@deepseek-ai/dsh-host-paper-trading'
import * as PaperTools from '@deepseek-ai/dsh-host-paper-trading/tools'
import type { PaperActor, PaperActorId, PaperCommand, PaperDecisionsPage, PaperRequestId } from '@deepseek-ai/dsh-host-paper-trading/types'

let context: Context | undefined
let upstream: Server | undefined
let directory: string | undefined
const requests: { method: string | undefined; path: string; key: string | string[] | undefined }[] = []

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (upstream !== undefined) {
    const closed = once(upstream, 'close')
    upstream.close()
    upstream.closeAllConnections()
    await closed
  }
  upstream = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
  requests.length = 0
})

async function mount(configPath: string): Promise<Context> {
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(directory!).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins['public-market'] = TradingMarket
  ctx.loader.builtins['paper-trading'] = PaperTrading
  ctx.loader.builtins.sessions = SessionStore
  ctx.loader.builtins.agents = AgentRegistry
  ctx.loader.builtins['system-prompt'] = SystemPrompt
  ctx.loader.builtins.tools = ToolRuntime
  ctx.loader.builtins['paper-tools'] = PaperTools
  ctx.loader.builtins['test-http'] = HttpServer
  ctx.loader.builtins['paper-http'] = PaperHttp
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  await ctx.loader.create({ name: 'cordis:paper-http', config: {
    allowedOrigin: `http://127.0.0.1:${String(ctx.webServer.port)}`,
    apiTokenPath: join(directory!, 'private', 'api-token'), requestTimeoutMs: 1000,
  } })
  await ctx.loader.await()
  return ctx
}

async function registerAgent(ctx: Context, id = 'loader'): Promise<Agent> {
  const session = Session.create(SessionId(id))
  const agent: Agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal),
  }
  await ctx.agents.register(agent)
  return agent
}

async function callDecision(ctx: Context, agent: Agent, args: object, callId: string) {
  const result = await ctx.tools.execute({ name: 'paper_decision', arguments: args,
    callId: ToolCallId(callId), rootCallId: ToolCallId('loader-root'), agent, signal: new AbortController().signal })
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error(`决策工具调用失败：${JSON.stringify(result.content)}`)
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
  return result.value
}

async function readDecisions(ctx: Context, params: URLSearchParams): Promise<PaperDecisionsPage> {
  const response = await fetch(`http://127.0.0.1:${String(ctx.webServer.port)}/api/paper/decisions?${params.toString()}`)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const raw: unknown = await response.json()
  return raw as PaperDecisionsPage
}

it('智能体决策经真实Loader、工具、SQLite和HTTP分页读取，重启幂等恢复且始终零私有交易请求', async () => {
  upstream = createServer((req, res) => {
    const path = req.url ?? ''
    requests.push({ method: req.method, path, key: req.headers['x-mbx-apikey'] })
    let body: object
    if (path.startsWith('/fapi/v1/exchangeInfo')) body = { symbols: [{
      symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
      filters: [
        { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
        { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '1000', stepSize: '0.001' },
        { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '1000', stepSize: '0.001' },
        { filterType: 'MIN_NOTIONAL', notional: '1' },
      ],
    }] }
    else if (path.startsWith('/fapi/v1/depth?')) body = { T: Date.now(), bids: [['99', '10']], asks: [['101', '10']] }
    else if (path.startsWith('/fapi/v1/premiumIndex?')) body = { symbol: 'BTCUSDT', markPrice: '100', time: Date.now() }
    else { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('测试行情来源没有监听端口。')
  const baseUrl = `http://127.0.0.1:${address.port}`
  directory = await mkdtemp(join(tmpdir(), 'dsh-paper-loader-'))
  const configPath = join(directory, 'cordis.yml')
  const databasePath = join(directory, 'paper.sqlite')
  await writeFile(configPath, [
    "- name: 'cordis:public-market'", '  config:',
    ...['usdmBaseUrl', 'coinmBaseUrl', 'spotBaseUrl', 'optionsBaseUrl'].map(key => `    ${key}: '${baseUrl}'`),
    '    markets: [usdm]', '    timeoutMs: 5000', '    refreshIntervalMs: 60000', '    cacheTtlMs: 10000',
    '    candleCacheTtlMs: 3000', '    candleCacheMaxEntries: 64', '    analyticsCacheTtlMs: 3000', '    analyticsCacheMaxEntries: 64',
    '    bookSampleIntervalMs: 5000', '    bookSampleMaxEntries: 120', '    bookMarketMaxEntries: 16',
    "- name: 'cordis:paper-trading'", '  config:', `    databasePath: '${databasePath.replaceAll('\\', '/')}'`,
    '    updateIntervalMs: 60000', '    quoteMaxAgeMs: 5000', "    makerFeeRate: '0.0005'", "    takerFeeRate: '0.001'",
    '    maxLeverage: 10', '    maxPositions: 10', '    maxOpenOrders: 10', '    snapshotHistoryLimit: 2', '    maxRecords: 1000', '',
    "- name: 'cordis:sessions'", "- name: 'cordis:agents'", "- name: 'cordis:system-prompt'",
    "- name: 'cordis:tools'", "- name: 'cordis:paper-tools'", "- name: 'cordis:test-http'", '  config:',
    "    host: '127.0.0.1'", '    port: 0', '',
  ].join('\n'))
  const actor: PaperActor = { kind: 'agent', name: 'loader', id: brandString<PaperActorId>('agent:loader'), agentId: 'loader', sessionId: 'loader' }
  const signal = new AbortController().signal
  const first = await mount(configPath)
  const agent = await registerAgent(first)
  await first.paperTrading.execute({ operation: 'create-account', requestId: brandString<PaperRequestId>('create'), name: '共享账户', initialCapital: '1000', asset: 'USDT' }, actor, signal)
  const holdArgs = {
    requestId: 'hold-one', roundId: 'round-one', symbol: 'BTCUSDT', action: 'hold', status: 'skipped',
    summary: '等待方向确认。', reasoning: '盘口尚未形成足够的方向信号。', dataAt: Date.now(),
  }
  const beforeHold = requests.length
  const holdResult = await callDecision(first, agent, holdArgs, 'decision-hold')
  expect(holdResult).toMatchObject({ decision: { ...holdArgs,
    actor: { ...actor, callId: 'decision-hold', rootCallId: 'loader-root' }, order: null }, replayed: false })
  expect(requests).toHaveLength(beforeHold)
  const buy: PaperCommand = { operation: 'place-order', requestId: brandString<PaperRequestId>('buy'), product: 'usdm', symbol: 'BTCUSDT', side: 'long',
    type: 'market', quantity: '1', leverage: 1 }
  const receipt = await first.paperTrading.execute(buy, actor, signal)
  expect((await first.paperTrading.snapshot(signal)).account).toMatchObject({ balance: '999.899', margin: '101', unrealizedPnl: '-1' })
  const beforeDecisionWrites = requests.length
  const executedArgs = { ...holdArgs, requestId: 'open-one', action: 'open-long', status: 'executed',
    summary: '按公开卖一价完成模拟开多。', reasoning: '方向信号已确认，按预定数量成交。', orderId: receipt.recordId }
  const executedResult = await callDecision(first, agent, executedArgs, 'decision-open')
  expect(executedResult).toMatchObject({ decision: { ...executedArgs,
    actor: { ...actor, callId: 'decision-open', rootCallId: 'loader-root' },
    order: { id: receipt.recordId, symbol: 'BTCUSDT', side: 'long', status: 'filled', actor, quantity: '1', filled: '1' },
  }, replayed: false })
  await callDecision(first, agent, { ...holdArgs, requestId: 'other-symbol', symbol: 'ETHUSDT' }, 'decision-other-symbol')
  await callDecision(first, await registerAgent(first, 'other-agent'), { ...holdArgs, requestId: 'other-actor' }, 'decision-other-actor')
  await callDecision(first, agent, { ...holdArgs, requestId: 'other-round', roundId: 'round-two' }, 'decision-other-round')
  const stored = await first.paperTrading.decisions({ limit: 200 })
  expect(stored.records).toHaveLength(5)
  expect(stored.nextCursor).toBeNull()
  const holdDecision = stored.records.find(record => record.requestId === holdArgs.requestId)
  const executedDecision = stored.records.find(record => record.requestId === executedArgs.requestId)
  expect(holdDecision).toBeDefined()
  expect(executedDecision).toBeDefined()
  expect(holdDecision?.id.length).toBeGreaterThan(0)
  expect(Number.isSafeInteger(holdDecision?.occurredAt)).toBe(true)
  expect(holdResult).toEqual({ decision: holdDecision, replayed: false })
  expect(executedResult).toEqual({ decision: executedDecision, replayed: false })
  expect(await callDecision(first, agent, holdArgs, 'decision-hold-retry')).toEqual({ decision: holdDecision, replayed: true })
  expect(await callDecision(first, agent, executedArgs, 'decision-open-retry')).toEqual({ decision: executedDecision, replayed: true })
  const query = new URLSearchParams({ limit: '1', symbol: 'BTCUSDT', actorId: actor.id, roundId: 'round-one' })
  const pageOne = await readDecisions(first, query)
  expect(pageOne.records).toHaveLength(1)
  expect(pageOne.nextCursor).toEqual(expect.any(String))
  if (pageOne.nextCursor === null) throw new Error('筛选后的决策应返回下一页游标。')
  query.set('cursor', pageOne.nextCursor)
  const pageTwo = await readDecisions(first, query)
  expect(pageTwo.records).toHaveLength(1)
  expect(pageTwo.nextCursor).toBeNull()
  const matchingDecisions = stored.records.filter(record =>
    record.requestId === holdArgs.requestId || record.requestId === executedArgs.requestId)
  expect([...pageOne.records, ...pageTwo.records]).toEqual(matchingDecisions)
  expect(requests).toHaveLength(beforeDecisionWrites)
  await first.fiber.dispose()
  const bytes = await readFile(databasePath)
  expect(bytes.subarray(0, 15).toString()).toBe('SQLite format 3')
  const count = requests.length
  const second = await mount(configPath)
  const resumedAgent = await registerAgent(second)
  expect(await second.paperTrading.execute(buy, actor, signal)).toEqual({ ...receipt, replayed: true })
  expect(await callDecision(second, resumedAgent, holdArgs, 'decision-hold-resume')).toEqual({ decision: holdDecision, replayed: true })
  expect(await callDecision(second, resumedAgent, executedArgs, 'decision-open-resume')).toEqual({ decision: executedDecision, replayed: true })
  const restored = await readDecisions(second, new URLSearchParams({ limit: '200' }))
  expect(restored).toEqual(stored)
  query.delete('cursor')
  expect(await readDecisions(second, query)).toEqual(pageOne)
  expect(requests).toHaveLength(count)
  expect((await second.paperTrading.records({ kind: 'trades', limit: 200 })).records).toMatchObject([{ actor, price: '101', quantity: '1' }])
  expect(requests).toHaveLength(3)
  expect(requests.every(request => request.method === 'GET' && request.key === undefined && !request.path.includes('/order'))).toBe(true)
})
