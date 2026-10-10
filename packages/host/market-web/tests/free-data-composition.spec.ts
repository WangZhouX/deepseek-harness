/** 正式Loader组合行情提供者和网页，外部币安仅替换为本地HTTP来源。 */
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import * as MarketWeb from '../src/index.ts'

let context: Context | undefined
let upstream: Server | undefined
let directory: string | undefined
const requests: { path: string; key: string | string[] | undefined }[] = []
const symbol = { symbol: 'BTCUSDT', pair: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL' }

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

it('四类公开数据经真实行情服务和HTTP返回原单位、缺失OI和缓存，卸载取消上游并自然收尾', async () => {
  const expiryDate = Date.UTC(new Date().getUTCFullYear() + 1, 0, 1, 8)
  const expiration = new Date(expiryDate).toISOString().slice(2, 10).replaceAll('-', '')
  const optionSymbol = `BTC-${expiration}-100-C`
  let waitForTrades = false
  let upstreamCanceled = false
  upstream = createServer((req, res) => {
    const path = req.url ?? ''
    requests.push({ path, key: req.headers['x-mbx-apikey'] })
    if (waitForTrades && path.includes('/aggTrades?')) {
      res.once('close', () => { upstreamCanceled = true })
      return
    }
    let body: object
    if (path.startsWith('/fapi/v1/exchangeInfo')) body = { symbols: [symbol] }
    else if (path.startsWith('/fapi/v1/ticker/24hr')) body = [{ symbol: 'BTCUSDT', lastPrice: '100' }]
    else if (path.startsWith('/fapi/v1/depth?')) body = { lastUpdateId: 1, T: 1999, bids: [['99', '2']], asks: [['101', '3']] }
    else if (path.startsWith('/fapi/v1/aggTrades?')) body = [{ a: 0, p: '100', q: '2', nq: '1', T: 1999, m: false }]
    else if (path.startsWith('/api/v3/exchangeInfo?')) body = { symbols: [symbol] }
    else if (path.startsWith('/api/v3/klines?')) body = [[1000, '100', '110', '90', '105', '2', 1999, '210', 3, '1', '100', '0']]
    else if (path === '/eapi/v1/exchangeInfo') body = {
      optionContracts: [{ baseAsset: 'BTC', quoteAsset: 'USDT', underlying: 'BTCUSDT', settleAsset: 'USDT' }],
      optionSymbols: [{ symbol: optionSymbol, expiryDate, side: 'CALL', strikePrice: '100', underlying: 'BTCUSDT', unit: 1, quoteAsset: 'USDT', status: 'TRADING' }],
    }
    else if (path.startsWith('/eapi/v1/openInterest?')) body = []
    else { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('测试来源端口无效。')
  const baseUrl = `http://127.0.0.1:${String(address.port)}`
  directory = await mkdtemp(join(tmpdir(), 'dsh-market-free-composition-'))
  const config = join(directory, 'cordis.yml')
  await writeFile(config, [
    "- name: 'cordis:market-provider'", '  config:',
    ...['usdmBaseUrl', 'coinmBaseUrl', 'spotBaseUrl', 'optionsBaseUrl'].map(key => `    ${key}: '${baseUrl}'`),
    '    markets: [usdm]', '    timeoutMs: 5000', '    refreshIntervalMs: 60000', '    cacheTtlMs: 10000',
    '    candleCacheTtlMs: 3000', '    candleCacheMaxEntries: 64', '    analyticsCacheTtlMs: 3000', '    analyticsCacheMaxEntries: 64',
    '    bookSampleIntervalMs: 5000', '    bookSampleMaxEntries: 120', '    bookMarketMaxEntries: 16',
    "- name: 'cordis:market-http'", '  config:', "    host: '127.0.0.1'", '    port: 0',
    '- id: market-web', "  name: 'cordis:market-web'", '  config:', "    title: '合约行情'", '    refreshIntervalMs: 5000',
    '    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80',
    '    maxMarketTrades: 100000', '    maxTradePages: 20', '    maxTradeWindowMs: 21600000', '    maxIndicatorCells: 4000', '',
  ].join('\n'))
  context = new Context()
  context.baseUrl = pathToFileURL(directory).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['market-provider'] = TradingMarket
  context.loader.builtins['market-http'] = HttpServer
  context.loader.builtins['market-web'] = MarketWeb
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await context.loader.await()
  const url = `http://127.0.0.1:${String(context.webServer.port)}/api/market/`
  const depth: unknown = await (await fetch(`${url}depth?product=usdm&symbol=BTCUSDT`)).json()
  expect(depth).toMatchObject({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
    sampleIntervalMs: 5000, snapshots: [{ updateId: 1, exchangeTime: 1999,
      bids: [{ price: 99, quantity: 2 }], asks: [{ price: 101, quantity: 3 }] }] })
  expect(await (await fetch(`${url}depth?product=usdm&symbol=BTCUSDT`)).json()).toEqual(depth)
  expect(await (await fetch(`${url}aggregate-trades?product=usdm&symbol=BTCUSDT&fromId=0`)).json()).toMatchObject({
    baseAsset: 'BTC', quoteAsset: 'USDT', trades: [{ id: 0, price: 100, quantity: 2, time: 1999, buyerMaker: false }],
  })
  expect(await (await fetch(`${url}spot-candles?symbol=BTCUSDT&interval=1m&limit=2`)).json()).toMatchObject({
    symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', candles: [{ quoteVolume: { value: 210, unit: 'USDT' }, takerBuyQuoteVolume: { value: 100, unit: 'USDT' } }],
  })
  expect(await (await fetch(`${url}option-chain?underlying=BTC&expiryRank=1`)).json()).toMatchObject({
    underlying: 'BTC', expiryDate, contracts: [{ symbol: optionSymbol, unit: 1, openInterest: null }],
  })
  expect(requests).toContainEqual({ path: `/eapi/v1/openInterest?underlyingAsset=BTC&expiration=${expiration}`, key: undefined })
  expect(requests.filter(row => row.path.includes('/depth?'))).toHaveLength(1)
  expect(requests.every(row => row.key === undefined)).toBe(true)
  waitForTrades = true
  const pending = fetch(`${url}aggregate-trades?product=usdm&symbol=BTCUSDT&fromId=1`)
  await vi.waitFor(() => { expect(requests.some(row => row.path.includes('fromId=1'))).toBe(true) })
  const entry = [...context.loader.entries()].find(row => row.options.id === 'market-web')
  await entry?.fiber?.dispose()
  expect((await pending).status).toBe(503)
  await vi.waitFor(() => { expect(upstreamCanceled).toBe(true) })
  expect((await fetch(`${url}depth?product=usdm&symbol=BTCUSDT`)).status).toBe(404)
})
