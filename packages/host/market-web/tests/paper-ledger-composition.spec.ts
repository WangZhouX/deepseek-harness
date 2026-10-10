/** 真实Loader、SQLite账本、HTTP与网页解码器的跨层验收；仅公开行情使用受控输入。 */
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '@deepseek-ai/dsh-host-market-binance'
import PaperTrading from '../../paper-trading/src/index.ts'
import { parsePaperReceipt } from '../../paper-trading/src/repository-codec.ts'
import type { PaperAsset, PaperCommand, PaperRecordId, PaperRequestId } from '../../paper-trading/src/types.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as PaperHttp from '../src/paper-http.ts'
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
