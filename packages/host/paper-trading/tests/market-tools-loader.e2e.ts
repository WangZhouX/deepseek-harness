/** 正式Loader组合K线工具与真实行情服务，仅替换公开HTTP上游。 */
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import PaperTrading from '../src/index.ts'
import * as paperTools from '../src/tools.ts'

let context: Context | undefined
let upstream: Server | undefined
let directory: string | undefined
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
})

it('正式工具经Loader读取、解析并返回原生K线，只发出无凭证的公开GET请求', async () => {
  const requests: { method: string | undefined; path: string; key: string | string[] | undefined }[] = []
  const formingOpenTime = Date.now()
  upstream = createServer((req, res) => {
    const path = req.url ?? ''
    requests.push({ method: req.method, path, key: req.headers['x-mbx-apikey'] })
    let body: object
    if (path === '/fapi/v1/exchangeInfo') body = { symbols: [{
      symbol: 'BTCUSDT', pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
      contractType: 'PERPETUAL', status: 'TRADING', underlyingType: 'COIN', underlyingSubType: [],
    }] }
    else if (path === '/fapi/v1/ticker/24hr') body = []
    else if (path.startsWith('/fapi/v1/klines?')) body = [
      [formingOpenTime, '110', '120', '100', '115', '3', formingOpenTime + 120_000, '340'],
      [0, '100', '120', '90', '110', '2', 59_999, '210'],
      [0, '100', '120', '90', '111', '2', 59_999, '210'],
    ]
    else { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('K线测试行情来源没有监听端口。')
  const baseUrl = `http://127.0.0.1:${address.port}`
  directory = await mkdtemp(join(tmpdir(), 'dsh-paper-candles-loader-'))
  const configPath = join(directory, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:sessions'", "- name: 'cordis:agents'", "- name: 'cordis:system-prompt'", "- name: 'cordis:tools'",
    "- name: 'cordis:public-market'", '  config:',
    ...['usdmBaseUrl', 'coinmBaseUrl', 'spotBaseUrl', 'optionsBaseUrl'].map(key => `    ${key}: '${baseUrl}'`),
    '    markets: [usdm]', '    timeoutMs: 5000', '    refreshIntervalMs: 60000', '    cacheTtlMs: 10000',
    '    candleCacheTtlMs: 3000', '    candleCacheMaxEntries: 64', '    analyticsCacheTtlMs: 3000', '    analyticsCacheMaxEntries: 64',
    '    bookSampleIntervalMs: 5000', '    bookSampleMaxEntries: 120', '    bookMarketMaxEntries: 16',
    "- name: 'cordis:paper-trading'", '  config:', "    databasePath: ':memory:'",
    '    updateIntervalMs: 60000', '    quoteMaxAgeMs: 5000', "    makerFeeRate: '0.0005'", "    takerFeeRate: '0.001'",
    '    maxLeverage: 10', '    maxPositions: 10', '    maxOpenOrders: 10', '    snapshotHistoryLimit: 2', '    maxRecords: 1000',
    "- name: 'cordis:paper-tools'", '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include, sessions: SessionStore, agents: AgentRegistry, 'system-prompt': SystemPrompt, tools: ToolRuntime,
    'public-market': TradingMarket, 'paper-trading': PaperTrading, 'paper-tools': paperTools,
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const session = Session.create(SessionId('loader-candles-agent'))
  const agent: Agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal),
  }
  ctx.effect(() => ctx.agents.register(agent))
  const result = await ctx.tools.execute({ name: 'paper_candles', arguments: { symbol: 'BTCUSDT', interval: '1m', limit: 2 },
    callId: ToolCallId('loader-candles-call'), agent, signal: new AbortController().signal })
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error(JSON.stringify(result.content))
  expect(result.value).toHaveProperty('observedAt', expect.any(Number))
  expect(result.value).toMatchObject({ symbol: 'BTCUSDT', interval: '1m', sourceStatus: 'ready', candles: [
    { openTime: 0, closeTime: 59_999, open: 100, high: 120, low: 90, close: 111, volume: 2, volumeAsset: 'BTC', closed: true },
    { openTime: formingOpenTime, closeTime: formingOpenTime + 120_000,
      open: 110, high: 120, low: 100, close: 115, volume: 3, volumeAsset: 'BTC', closed: false },
  ] })
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
  expect(requests.map(request => request.path).sort()).toEqual([
    '/fapi/v1/exchangeInfo', '/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=2', '/fapi/v1/ticker/24hr',
  ])
  expect(requests.every(request => request.method === 'GET' && request.key === undefined && !request.path.includes('/order'))).toBe(true)
})
