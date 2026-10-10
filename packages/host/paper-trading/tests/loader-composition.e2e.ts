/** 正式Loader组合真实行情提供者与共享模拟账本；仅币安上游替换为本地HTTP。 */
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
import { brandString } from '@deepseek-ai/dsh-brand'
import TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import PaperTrading from '../src/index.ts'
import type { PaperActor, PaperActorId, PaperCommand, PaperRequestId } from '../src/types.ts'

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
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

it('本地账本经Loader执行公开盘口成交、持久化并在重启后幂等恢复，始终零私有交易请求', async () => {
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
  ].join('\n'))
  const actor: PaperActor = { kind: 'agent', name: 'Loader策略', id: brandString<PaperActorId>('agent:loader'), agentId: 'loader', sessionId: 'loader' }
  const signal = new AbortController().signal
  const first = await mount(configPath)
  await first.paperTrading.execute({ operation: 'create-account', requestId: brandString<PaperRequestId>('create'), name: '共享账户', initialCapital: '1000', asset: 'USDT' }, actor, signal)
  const buy: PaperCommand = { operation: 'place-order', requestId: brandString<PaperRequestId>('buy'), product: 'usdm', symbol: 'BTCUSDT', side: 'long',
    type: 'market', quantity: '1', leverage: 1 }
  const receipt = await first.paperTrading.execute(buy, actor, signal)
  expect((await first.paperTrading.snapshot(signal)).account).toMatchObject({ balance: '999.899', margin: '101', unrealizedPnl: '-1' })
  await first.fiber.dispose()
  const bytes = await readFile(databasePath)
  expect(bytes.subarray(0, 15).toString()).toBe('SQLite format 3')
  const count = requests.length
  const second = await mount(configPath)
  expect(await second.paperTrading.execute(buy, actor, signal)).toEqual({ ...receipt, replayed: true })
  expect(requests).toHaveLength(count)
  expect((await second.paperTrading.records({ kind: 'trades', limit: 200 })).records).toMatchObject([{ actor, price: '101', quantity: '1' }])
  expect(requests).toHaveLength(3)
  expect(requests.every(request => request.method === 'GET' && request.key === undefined && !request.path.includes('/order'))).toBe(true)
})
