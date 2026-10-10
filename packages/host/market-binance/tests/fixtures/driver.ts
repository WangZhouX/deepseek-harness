/** 通过正式 profile 与 Loader 读取公开行情，并验证进程能够自然退出。 */
import { writeFile } from 'node:fs/promises'
import type {} from '../../src/index.ts'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const overlay = process.argv[2]
if (overlay === undefined) throw new Error('行情组合测试需要补丁路径')
const ctx = await bootProductionProfile({ binName: 'market-binance-test', profile: 'headless', overlayPaths: [overlay] })
try {
  const market = ctx.get('tradingMarket')
  if (market === undefined) throw new Error('行情服务未激活')
  const views = await Promise.all([market.snapshot(), market.snapshot()])
  await writeFile('market-snapshot.json', JSON.stringify(views))
  const request = { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', limit: 100 } as const
  const first = await market.candles(request, new AbortController().signal)
  const second = await market.candles(request, new AbortController().signal)
  await writeFile('market-candles.json', JSON.stringify([first, second]))
  const depthRequest = { product: 'usdm', symbol: 'BTCUSDT' } as const
  const depth = await market.depth(depthRequest, new AbortController().signal)
  const cachedDepth = await market.depth(depthRequest, new AbortController().signal)
  const trades = await market.aggregateTrades(depthRequest, new AbortController().signal)
  const cachedTrades = await market.aggregateTrades(depthRequest, new AbortController().signal)
  const spot = await market.spotCandles({ symbol: 'BTCUSDT', interval: '1m', limit: 100 }, new AbortController().signal)
  const options = await market.optionChain({ underlying: 'BTC', expiryRank: 1 }, new AbortController().signal)
  await writeFile('market-analytics.json', JSON.stringify({ depth, cachedDepth, trades, cachedTrades, spot, options }))
} finally {
  await ctx.fiber.dispose()
}
