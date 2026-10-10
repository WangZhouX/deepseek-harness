import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, onTestFinished } from 'vitest'
import { runLoaderSmoke, LOADER_SMOKE_TEST_TIMEOUT_MS } from '@deepseek-ai/dsh-loader-smoke'
import type { MarketCandles, MarketSnapshot } from '../src/types.ts'
import type { MarketAggregateTrades, MarketDepthHistory, MarketOptionChain, MarketSpotCandles } from '../src/analytics-types.ts'

it.each([false, true])('实际 Loader 组合读取行情并自然退出（币本位失败=%s）', async (coinmFailure) => {
  const requests: { method: string | undefined; path: string; key: string | string[] | undefined }[] = []
  const expiryDate = Date.UTC(2099, 11, 25, 8)
  const server = createServer((req, res) => {
    const path = req.url ?? ''
    requests.push({ method: req.method, path, key: req.headers['x-mbx-apikey'] })
    if (coinmFailure && path === '/dapi/v1/exchangeInfo') { res.writeHead(503).end(); return }
    if (path === '/fapi/v1/depth?symbol=BTCUSDT&limit=1000') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        lastUpdateId: 1027024, E: 1589436922972, T: 1589436922959,
        bids: [['60000.00', '2.000']], asks: [['60001.00', '3.000']],
      }))
      return
    }
    if (path === '/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1000') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([
        { a: 5933014, p: '60000.00', q: '1.250', nq: '1.000', f: 100, l: 105, T: 1589436922959, m: false },
      ]))
      return
    }
    if (path === '/api/v3/exchangeInfo?symbol=BTCUSDT') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ symbols: [
        { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' },
      ] }))
      return
    }
    if (path === '/eapi/v1/exchangeInfo') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        optionContracts: [{ baseAsset: 'BTC', quoteAsset: 'USDT', underlying: 'BTCUSDT', settleAsset: 'USDT' }],
        optionSymbols: [{ symbol: 'BTC-991225-85000-C', expiryDate, side: 'CALL', strikePrice: '85000.000',
          underlying: 'BTCUSDT', unit: 1, quoteAsset: 'USDT', status: 'TRADING' },
        { symbol: 'BTC-991225-90000-P', expiryDate, side: 'PUT', strikePrice: '90000.000',
          underlying: 'BTCUSDT', unit: 1, quoteAsset: 'USDT', status: 'TRADING' }],
      }))
      return
    }
    if (path === '/eapi/v1/openInterest?underlyingAsset=BTC&expiration=991225') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([
        { symbol: 'BTC-991225-85000-C', sumOpenInterest: '1.500', sumOpenInterestUsd: '90000', timestamp: '1589436922959' },
      ]))
      return
    }
    if (path.includes('/klines?')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([
        [1000, '60000', '61000', '59000', '60500', '2', 1999, '120000', 3, '1', '60000', '0'],
      ]))
      return
    }
    const coinm = path.startsWith('/dapi/')
    const symbol = coinm ? 'BTCUSD_PERP' : 'BTCUSDT'
    const body = path.endsWith('exchangeInfo') ? { symbols: [{
      symbol, pair: coinm ? 'BTCUSD' : 'BTCUSDT', status: 'TRADING', contractStatus: 'TRADING',
      baseAsset: 'BTC', quoteAsset: coinm ? 'USD' : 'USDT', marginAsset: coinm ? 'BTC' : 'USDT', contractType: 'PERPETUAL',
      underlyingType: 'COIN', underlyingSubType: ['PoW', '未知标签'],
    }] } : [{ symbol, lastPrice: '60000', priceChangePercent: '3.25', volume: '10', quoteVolume: '1000', baseVolume: '0.01' }]
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  onTestFinished(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('行情测试服务没有端口')
  let snapshots: MarketSnapshot[] = []
  let candles: MarketCandles[] = []
  let analytics: {
    depth: MarketDepthHistory
    cachedDepth: MarketDepthHistory
    trades: MarketAggregateTrades
    cachedTrades: MarketAggregateTrades
    spot: MarketSpotCandles
    options: MarketOptionChain
  } | undefined
  const driver = resolve(import.meta.dirname, 'fixtures/driver.ts')
  await runLoaderSmoke({
    label: '公开币安行情组合', tempDirPrefix: 'market-binance-',
    binScript: driver, libBinScript: driver,
    configPath: resolve(import.meta.dirname, 'fixtures/market.patch.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.base.json'),
    env: { DSH_MARKET_TEST_URL: `http://127.0.0.1:${address.port}` },
    inspect: async (cwd) => {
      snapshots = JSON.parse(await readFile(resolve(cwd, 'market-snapshot.json'), 'utf8')) as MarketSnapshot[]
      candles = JSON.parse(await readFile(resolve(cwd, 'market-candles.json'), 'utf8')) as MarketCandles[]
      analytics = JSON.parse(await readFile(resolve(cwd, 'market-analytics.json'), 'utf8')) as typeof analytics
    },
  })
  expect(snapshots).toHaveLength(2)
  expect(snapshots[0]).toEqual(snapshots[1])
  expect(snapshots[0]?.contracts).toHaveLength(coinmFailure ? 1 : 2)
  expect(snapshots[0]?.contracts[0]).toMatchObject({ category: 'COIN', labels: ['PoW', '未知标签'], ticker: { priceChangePercent: 3.25 } })
  expect(snapshots[0]?.sources.map(source => source.status)).toEqual(['ready', coinmFailure ? 'error' : 'ready'])
  expect(candles).toHaveLength(2)
  expect(candles[0]).toEqual(candles[1])
  expect(candles[0]).toMatchObject({ product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract: { id: 'usdm:BTCUSDT' } })
  expect(candles[0]?.candles[0]).toMatchObject({
    open: 60000, close: 60500, volume: { value: 2, unit: 'BTC', kind: 'base-asset' },
    quoteVolume: { value: 120000, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
    takerBuyVolume: { value: 1, unit: 'BTC', kind: 'base-asset' },
    takerBuyQuoteVolume: { value: 60000, unit: 'USDT', kind: 'quote-asset' },
  })
  expect(analytics?.depth).toEqual(analytics?.cachedDepth)
  expect(analytics?.depth).toMatchObject({ product: 'usdm', symbol: 'BTCUSDT', sampleIntervalMs: 5000 })
  expect(analytics?.depth.snapshots).toHaveLength(1)
  expect(analytics?.depth.snapshots[0]).toMatchObject({
    updateId: 1027024, exchangeTime: 1589436922959, baseAsset: 'BTC', quoteAsset: 'USDT',
    bids: [{ price: 60000, quantity: 2 }], asks: [{ price: 60001, quantity: 3 }],
  })
  expect(analytics?.trades).toEqual(analytics?.cachedTrades)
  expect(analytics?.trades.trades).toEqual([
    { id: 5933014, price: 60000, quantity: 1.25, time: 1589436922959, buyerMaker: false },
  ])
  expect(analytics?.spot).toMatchObject({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT' })
  expect(analytics?.spot.candles[0]?.takerBuyQuoteVolume).toEqual({ value: 60000, unit: 'USDT', kind: 'quote-asset' })
  expect(analytics?.options).toMatchObject({ underlying: 'BTC', quoteAsset: 'USDT', expiryDate })
  expect(analytics?.options.contracts.map(entry => entry.openInterest)).toEqual([1.5, null])
  expect(requests).toHaveLength(11)
  expect(requests.every(request => request.method === 'GET' && request.key === undefined)).toBe(true)
  expect(requests.filter(request => request.path.includes('/klines'))).toEqual([
    { method: 'GET', path: '/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=100', key: undefined },
    { method: 'GET', path: '/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=100', key: undefined },
  ])
  expect(requests.filter(request => request.path.includes('/depth') || request.path.includes('/aggTrades'))).toHaveLength(2)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
