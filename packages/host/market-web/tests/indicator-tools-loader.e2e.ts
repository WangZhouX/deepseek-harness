/** 原生指标工具通过真实Loader读取公开行情；外部HTTP上游由本地服务替代。 */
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
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import * as indicatorTools from '../src/indicator-tools.ts'
import type { IndicatorQueryBundle, IndicatorQueryResult } from '../src/indicator-query-types.ts'

const minute = 60_000

function curve(result: IndicatorQueryResult, key: string): number {
  const point = result.data.series.find(series => series.key === key)?.points.items.at(-1)
  if (point === undefined) throw new Error(`指标${result.id}缺少${key}数值。`)
  return point.value
}

it('Loader组合直接返回经典与特色指标，公开GET不携带凭证，卸载移除工具', async () => {
  const requests: { method: string | undefined; path: string; key: string | string[] | undefined; authorization: string | undefined }[] = []
  const formingOpenTime = Date.now()
  const start = formingOpenTime - 8 * minute
  const rows = Array.from({ length: 9 }, (_, index) => {
    const close = 100 + 2 * index
    const openTime = start + index * minute
    return [openTime, String(close - 1), String(close + 2), String(close - 2), String(close),
      '10', openTime + minute - 1, String(close * 10), 2, '6', String(close * 6), '0']
  })
  const upstream = createServer((req, res) => {
    const path = req.url ?? ''
    requests.push({ method: req.method, path, key: req.headers['x-mbx-apikey'], authorization: req.headers.authorization })
    const url = new URL(path, 'http://127.0.0.1')
    let body: object
    if (url.pathname === '/fapi/v1/exchangeInfo') body = { symbols: [{
      symbol: 'BTCUSDT', pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
      contractType: 'PERPETUAL', status: 'TRADING', underlyingType: 'COIN', underlyingSubType: [],
    }] }
    else if (url.pathname === '/fapi/v1/ticker/24hr') body = []
    else if (url.pathname === '/fapi/v1/klines' && url.searchParams.get('symbol') === 'BTCUSDT'
      && url.searchParams.get('interval') === '1m') {
      const endTime = url.searchParams.get('endTime')
      const limit = Number(url.searchParams.get('limit'))
      body = rows.filter(row => endTime === null || Number(row[0]) <= Number(endTime)).slice(-limit)
    } else { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  onTestFinished(async () => {
    const closed = once(upstream, 'close')
    upstream.close()
    upstream.closeAllConnections()
    await closed
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('指标测试上游没有监听端口。')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const directory = await mkdtemp(join(tmpdir(), 'dsh-indicator-tools-loader-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() }
    finally { await rm(directory, { recursive: true, force: true }) }
  })
  const configPath = join(directory, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:sessions'", "- name: 'cordis:agents'", "- name: 'cordis:system-prompt'",
    "- name: 'cordis:tools'", '  config:', '    mode: native',
    "- name: 'cordis:public-market'", '  config:',
    ...['usdmBaseUrl', 'coinmBaseUrl', 'spotBaseUrl', 'optionsBaseUrl'].map(key => `    ${key}: '${baseUrl}'`),
    '    markets: [usdm]', '    timeoutMs: 5000', '    refreshIntervalMs: 60000', '    cacheTtlMs: 10000',
    '    candleCacheTtlMs: 3000', '    candleCacheMaxEntries: 64', '    analyticsCacheTtlMs: 3000', '    analyticsCacheMaxEntries: 64',
    '    bookSampleIntervalMs: 5000', '    bookSampleMaxEntries: 120', '    bookMarketMaxEntries: 16',
    '- id: indicator-tools', "  name: 'cordis:indicator-tools'", '  config:',
    '    inputCandles: 4', '    maxCandles: 20', '    warmupCandles: 5', '    maxRegions: 10',
    '    analytics:', '      maxTrades: 1000', '      maxTradePages: 2', '      maxTradeWindowMs: 600000', '      maxCells: 100',
    '    maxIndicators: 8', '    maxSamples: 3', '    maxResponseBytes: 1000000', '    requestTimeoutMs: 5000', '',
  ].join('\n'))
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include, sessions: SessionStore, agents: AgentRegistry, 'system-prompt': SystemPrompt, tools: ToolRuntime,
    'public-market': TradingMarket, 'indicator-tools': indicatorTools,
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  expect('default' in indicatorTools).toBe(false)
  expect(ctx.get('paperTrading')).toBeUndefined()
  const session = Session.create(SessionId('loader-indicator-agent'))
  const agent: Agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal),
  }
  ctx.effect(() => ctx.agents.register(agent))
  expect(ctx.tools.get('paper_indicator_catalog', agent)).toBeDefined()
  expect(ctx.tools.get('paper_indicators', agent)).toBeDefined()
  expect(ctx.tools.get('paper_order', agent)).toBeUndefined()
  expect(ctx.tools.schemas(agent).map(schema => schema.name).sort()).toEqual(['paper_indicator_catalog', 'paper_indicators'])

  const catalog = await ctx.tools.execute({ name: 'paper_indicator_catalog', arguments: { category: 'classic', availability: 'available' },
    callId: ToolCallId('loader-indicator-catalog'), agent, signal: new AbortController().signal })
  expect(catalog.isError).toBe(false)
  if (catalog.isError) throw new Error(JSON.stringify(catalog.content))
  const entries = (catalog.value as { entries: { id: string; category: string; availability: string }[] }).entries
  for (const expected of [
    { id: 'macd', category: 'classic', availability: 'available', reason: null,
      parameters: [{ name: 'fast', value: 12 }, { name: 'slow', value: 26 }, { name: 'signal', value: 9 }] },
    { id: 'boll', category: 'classic', availability: 'available', reason: null },
    { id: 'kdj', category: 'classic', availability: 'available', reason: null },
  ]) expect(entries.find(entry => entry.id === expected.id)).toMatchObject(expected)
  expect(entries.every(entry => entry.category === 'classic' && entry.availability === 'available')).toBe(true)
  expect(catalog.content).toEqual([{ type: 'text', text: JSON.stringify(catalog.value) }])

  const pending = await ctx.tools.execute({ name: 'paper_indicator_catalog', arguments: { category: 'featured', availability: 'pending' },
    callId: ToolCallId('loader-indicator-catalog-pending'), agent, signal: new AbortController().signal })
  expect(pending.isError).toBe(false)
  if (pending.isError) throw new Error(JSON.stringify(pending.content))
  const pendingEntries = (pending.value as { entries: { category: string; availability: string; reason: string | null }[] }).entries
  expect(pendingEntries.length).toBeGreaterThan(0)
  expect(pendingEntries.every(entry => entry.category === 'featured' && entry.availability === 'pending'
    && typeof entry.reason === 'string' && entry.reason.length > 0)).toBe(true)

  const indicators = [
    { id: 'macd', parameters: [{ name: 'fast', value: 2 }, { name: 'slow', value: 3 }, { name: 'signal', value: 2 }] },
    { id: 'boll', parameters: [{ name: 'period', value: 3 }, { name: 'multiplier', value: 2 }] },
    { id: 'kdj', parameters: [{ name: 'period', value: 3 }, { name: 'k', value: 3 }, { name: 'd', value: 3 }] },
    { id: 'supertrend', parameters: [{ name: 'period', value: 2 }, { name: 'multiplier', value: 1 }] },
  ]
  const result = await ctx.tools.execute({ name: 'paper_indicators', arguments: {
    symbol: 'BTCUSDT', interval: '1m', indicators, limit: 2, closedOnly: true,
  }, callId: ToolCallId('loader-indicators-closed'), agent, signal: new AbortController().signal })
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error(JSON.stringify(result.content))
  const value = result.value as IndicatorQueryBundle
  expect(value).toMatchObject({ symbol: 'BTCUSDT', product: 'usdm', interval: '1m',
    sourceStatus: 'ready', sourceError: null, historyStart: start, inputCandles: 8, closedOnly: true })
  expect(Number.isSafeInteger(value.observedAt)).toBe(true)
  expect(value.observedAt).toBeGreaterThanOrEqual(formingOpenTime)
  expect(value.indicators.map(indicator => indicator.id)).toEqual(['macd', 'boll', 'kdj', 'supertrend'])
  expect(value.indicators.every(indicator => indicator.status === 'ready' && indicator.reason === null && indicator.truncated)).toBe(true)
  const [macd, boll, kdj, supertrend] = value.indicators as [
    IndicatorQueryResult, IndicatorQueryResult, IndicatorQueryResult, IndicatorQueryResult,
  ]
  expect(macd.resolvedParameters).toEqual(indicators[0]!.parameters)
  expect(macd.data.series.map(series => series.key)).toEqual(['dif', 'dea', 'histogram'])
  expect(boll.data.series.map(series => series.key)).toEqual(['upper', 'middle', 'lower'])
  expect(kdj.data.series.map(series => series.key)).toEqual(['k', 'd', 'j'])
  expect(curve(macd, 'dif')).toBeCloseTo(1)
  expect(curve(macd, 'dea')).toBeCloseTo(1)
  expect(curve(macd, 'histogram')).toBeCloseTo(0)
  expect(curve(boll, 'middle')).toBe(112)
  expect(curve(boll, 'upper')).toBeCloseTo(112 + 2 * Math.sqrt(8 / 3))
  expect(curve(boll, 'lower')).toBeCloseTo(112 - 2 * Math.sqrt(8 / 3))
  expect(curve(kdj, 'k')).toBeCloseTo(72.80521262002743)
  expect(curve(kdj, 'd')).toBeCloseTo(68.41563786008231)
  expect(curve(kdj, 'j')).toBeCloseTo(81.58436213991769)
  expect(curve(supertrend, 'supertrend')).toBe(110)
  expect(supertrend.data.directions).toMatchObject({ total: 3, truncated: true,
    items: [{ openTime: formingOpenTime - 2 * minute, value: 'up', confirmed: true, candleClosed: true },
      { openTime: formingOpenTime - minute, value: 'up', confirmed: true, candleClosed: true }] })
  for (const indicator of value.indicators) {
    for (const series of indicator.data.series) {
      expect(series.points).toMatchObject({ total: 3, truncated: true })
      expect(series.points.items).toHaveLength(2)
      expect(series.points.items.every(point => point.confirmed && point.candleClosed && point.openTime < formingOpenTime)).toBe(true)
      expect(series.points.items.at(-1)?.confirmedAt).toBe(formingOpenTime)
    }
  }
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(value) }])

  const live = await ctx.tools.execute({ name: 'paper_indicators', arguments: {
    symbol: 'BTCUSDT', interval: '1m', indicators: [indicators[1]!], limit: 1, closedOnly: false,
  }, callId: ToolCallId('loader-indicators-live'), agent, signal: new AbortController().signal })
  expect(live.isError).toBe(false)
  if (live.isError) throw new Error(JSON.stringify(live.content))
  const liveValue = live.value as IndicatorQueryBundle
  expect(liveValue).toMatchObject({ inputCandles: 9, closedOnly: false, sourceStatus: 'ready' })
  expect(liveValue.indicators[0]!.data.series[0]!.points.items[0]).toMatchObject({
    openTime: formingOpenTime, confirmedAt: formingOpenTime + minute, confirmed: false, candleClosed: false,
  })

  expect(requests.filter(request => request.path.startsWith('/fapi/v1/klines?')).length).toBeGreaterThan(1)
  expect(requests.every(request => request.method === 'GET' && request.key === undefined && request.authorization === undefined)).toBe(true)
  expect(requests.every(request => ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/klines']
    .includes(new URL(request.path, baseUrl).pathname))).toBe(true)
  expect(requests.every(request => !/[?&](?:signature|timestamp)=/.test(request.path) && !request.path.includes('/order'))).toBe(true)
  expect(requests.filter(request => request.path.startsWith('/fapi/v1/klines?')).every(request =>
    [...new URL(request.path, baseUrl).searchParams.keys()].every(key => ['symbol', 'interval', 'limit', 'endTime'].includes(key)))).toBe(true)
  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.id === 'indicator-tools')
  if (entry === undefined) throw new Error('Loader没有指标工具条目。')
  await ctx.loader.update(entry.id, { disabled: true })
  await ctx.loader.await()
  expect(ctx.tools.get('paper_indicator_catalog', agent)).toBeUndefined()
  expect(ctx.tools.get('paper_indicators', agent)).toBeUndefined()
  expect(ctx.tools.schemas(agent)).toEqual([])
  expect(ctx.get('tradingMarket')).toBeDefined()
}, 30_000)
