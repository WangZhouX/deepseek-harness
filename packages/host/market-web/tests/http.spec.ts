/** 临时 cordis.yml 经真实 Loader 启动 HTTP，验证公开数据、静态页面及插件卸载。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import type { MarketContract, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import type { MarketPage } from '../src/protocol.ts'
import * as MarketWeb from '../src/index.ts'

let root: string | undefined
let context: Context | undefined
let failure: Error | string | undefined
let reads = 0
const staticPaths = vi.hoisted(() => ({ packageDist: '', fixtureDist: '' }))
// 文件边界映射保持测试目录隔离；HTTP、Loader 和静态文件处理仍使用生产实现。
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const [file, ...options] = args
      const target = typeof file === 'string' && file.startsWith(staticPaths.packageDist)
        ? join(staticPaths.fixtureDist, relative(staticPaths.packageDist, file)) : file
      return actual.readFile(target, ...options)
    },
  }
})
const snapshot: MarketSnapshot = {
  contracts: [], updatedAt: 123,
  sources: [
    { product: 'usdm', name: 'USDⓈ-M', status: 'ready', lastSuccessfulAt: 123, error: null },
    { product: 'coinm', name: 'COIN-M', status: 'error', lastSuccessfulAt: null, error: '上游不可达。' },
  ],
}
let currentSnapshot = snapshot

class FixtureMarket extends Service {
  constructor(ctx: Context) { super(ctx, 'tradingMarket') }
  async snapshot(): Promise<MarketSnapshot> {
    reads += 1
    if (failure !== undefined) throw failure
    return currentSnapshot
  }
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  failure = undefined
  reads = 0
  currentSnapshot = snapshot
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const indicatorRows = ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80']
const analyticsRows = ['    maxMarketTrades: 100000', '    maxTradePages: 20', '    maxTradeWindowMs: 21600000', '    maxIndicatorCells: 4000']
async function load(configRows: readonly string[] = ["    title: '合约 <行情>'", '    refreshIntervalMs: 5000'], chartRows: readonly string[] = indicatorRows,
  freeRows: readonly string[] = analyticsRows): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-market-web-'))
  const dist = join(root, 'dist')
  staticPaths.packageDist = join(process.cwd(), 'packages', 'host', 'market-web', 'lib', 'frontend')
  staticPaths.fixtureDist = dist
  await mkdir(dist)
  const index = join(dist, 'index.html')
  await writeFile(index, '<head><title>__MARKET_TITLE__</title>__MARKET_CONFIG__</head><body>行情测试</body>')
  await writeFile(join(dist, 'app.js'), 'export {}')
  await writeFile(join(dist, 'styles.css'), 'body {color: white}')
  const config = join(root, 'cordis.yml')
  await writeFile(config, [
    "- name: 'cordis:market-provider'",
    "- name: 'cordis:market-http'",
    '  config:', "    host: '127.0.0.1'", '    port: 0',
    '- id: market-web', "  name: 'cordis:market-web'", '  config:',
    ...configRows, ...chartRows, ...freeRows, '',
  ].join('\n'))
  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  context.loader.builtins['market-provider'] = FixtureMarket
  context.loader.builtins['market-http'] = HttpServer
  context.loader.builtins['market-web'] = MarketWeb
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await context.loader.await()
  return context
}

describe('真实 Loader HTTP 组合', () => {
  it.each(analyticsRows.flatMap((row, index) => [
    analyticsRows.filter((_value, position) => position !== index),
    analyticsRows.map((value, position) => position === index ? row.replace(/\d+$/, '0') : value),
    analyticsRows.map((value, position) => position === index ? `${row}.5` : value),
  ]).map(rows => [rows]))('免费数据资源缺失、越界或不是整数时不发布路由：%j', async (freeRows) => {
    const loaded = await load(["    title: '行情'", '    refreshIntervalMs: 5000'], indicatorRows, freeRows)
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber?.state).toBe(FiberState.FAILED)
    expect((await fetch(`http://127.0.0.1:${String(loaded.webServer.port)}/api/market/depth?product=usdm&symbol=BTCUSDT`)).status).toBe(404)
  })

  it('页面注入经过 HTML 转义的显式指标资源配置', async () => {
    const loaded = await load()
    const address = `http://127.0.0.1:${String(loaded.webServer.port)}`
    const html = await (await fetch(address)).text()
    expect(html).toContain('name="market-indicator-config" content="{&quot;maxCandles&quot;:10000,&quot;warmupCandles&quot;:1000,&quot;maxRegions&quot;:80,&quot;analytics&quot;:{&quot;maxTrades&quot;:100000,&quot;maxTradePages&quot;:20,&quot;maxTradeWindowMs&quot;:21600000,&quot;maxCells&quot;:4000}}"')
  })

  it.each([
    ['    maxIndicatorCandles: 1000', '    indicatorWarmupCandles: 600', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 999', '    indicatorWarmupCandles: 200', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 199', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 0'],
    ['    maxIndicatorCandles: 100001', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000.5', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 5001', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000.5', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 1001'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80.5'],
    ['    indicatorWarmupCandles: 1000', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    maxIndicatorRegions: 80'],
    ['    maxIndicatorCandles: 10000', '    indicatorWarmupCandles: 1000'],
  ])('指标资源配置无效时不发布路由：%j', async (...chartRows) => {
    const loaded = await load(["    title: '行情'", '    refreshIntervalMs: 5000'], chartRows)
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber?.state).toBe(FiberState.FAILED)
    const address = `http://127.0.0.1:${String(loaded.webServer.port)}`
    for (const path of ['/', '/api/market/snapshot', '/api/market/contracts', '/api/market/candles']) {
      expect((await fetch(`${address}${path}`)).status).toBe(404)
    }
  })

  it.each([
    ['    maxIndicatorCandles: 1000', '    indicatorWarmupCandles: 500', '    maxIndicatorRegions: 1'],
    ['    maxIndicatorCandles: 100000', '    indicatorWarmupCandles: 5000', '    maxIndicatorRegions: 1000'],
  ])('指标资源配置接受边界整数：%j', async (...chartRows) => {
    const loaded = await load(["    title: '行情'", '    refreshIntervalMs: 5000'], chartRows)
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber?.state).toBe(FiberState.ACTIVE)
    expect((await fetch(`http://127.0.0.1:${String(loaded.webServer.port)}/api/market/snapshot`)).status).toBe(200)
  })

  it('公开快照明确部分来源错误，GET/HEAD与只读方法正确，并释放所有路由', async () => {
    const loaded = await load()
    const address = `http://127.0.0.1:${String(loaded.webServer.port)}`
    const api = await fetch(`${address}/api/market/snapshot`)
    expect(api.status).toBe(200)
    expect(api.headers.get('cache-control')).toBe('no-store')
    expect(await api.json()).toEqual(snapshot)
    const head = await fetch(`${address}/api/market/snapshot`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await fetch(`${address}/api/market/snapshot`, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')

    const page = await fetch(address)
    expect(page.headers.get('x-frame-options')).toBeNull()
    expect(await page.text()).toContain('<title>合约 &lt;行情&gt;</title>')
    expect(await (await fetch(`${address}/index.html`)).text()).toContain('name="market-refresh-interval" content="5000"')
    expect((await fetch(`${address}/app.js`)).headers.get('content-type')).toContain('javascript')
    expect((await fetch(`${address}/styles.css`)).status).toBe(200)
    const headPage = await fetch(address, { method: 'HEAD' })
    expect(headPage.status).toBe(200)
    expect(await headPage.text()).toBe('')
    expect((await fetch(`${address}/missing.js`)).status).toBe(404)
    expect((await fetch(`${address}/..%2fsecret`)).status).toBe(403)
    expect((await fetch(address, { method: 'POST' })).status).toBe(405)

    failure = new Error('内部错误不可回传。')
    const failed = await fetch(`${address}/api/market/snapshot`)
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: '行情快照暂时无法读取，请稍后重试。' })
    failure = '非 Error 来源拒绝不可回传。'
    const rejected = await fetch(`${address}/api/market/snapshot`)
    expect(rejected.status).toBe(503)
    expect(await rejected.json()).toEqual({ error: '行情快照暂时无法读取，请稍后重试。' })
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber).toBeDefined()
    await entry?.fiber?.dispose()
    expect((await fetch(`${address}/api/market/snapshot`)).status).toBe(404)
    expect((await fetch(address)).status).toBe(404)
    const disposeRoute = loaded.webServer.register({ kind: 'exact', path: '/api/market/snapshot', handler: (_req, res) => { res.end('新路由') } })
    const disposeFallback = loaded.webServer.registerFallback((_req, res) => { res.end('新页面') })
    expect(await (await fetch(`${address}/api/market/snapshot`)).text()).toBe('新路由')
    disposeRoute()
    disposeFallback()
  })

  it.each([
    ["    title: ''", '    refreshIntervalMs: 5000'],
    ["    title: '行情'", '    refreshIntervalMs: 999'],
    ["    title: '行情'", '    refreshIntervalMs: 5000.5'],
    ["    title: '行情'"],
    ['    refreshIntervalMs: 5000'],
  ])('配置无效时 Loader 不发布页面或API：%j', async (...configRows) => {
    const loaded = await load(configRows)
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    expect(entry?.fiber?.state).toBe(FiberState.FAILED)
    const address = `http://127.0.0.1:${String(loaded.webServer.port)}`
    expect((await fetch(address)).status).toBe(404)
    expect((await fetch(`${address}/api/market/snapshot`)).status).toBe(404)
  })

  it('分页只传当页，概览完整，每次只读取一次共享快照，支持HEAD并随插件卸载', async () => {
    currentSnapshot = { ...snapshot, contracts: Array.from({ length: 55 }, (_, index): MarketContract => {
      const symbol = `C${String(54 - index).padStart(2, '0')}USDT`
      return { id: `usdm:${symbol}` as MarketContract['id'], product: 'usdm', symbol, pair: symbol, baseAsset: symbol,
        quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: ['AI'],
        ticker: { lastPrice: index, priceChangePercent: index - 27, highPrice: null, lowPrice: null,
          volume: null, quoteVolume: null, baseVolume: null, closeTime: null } }
    }) }
    const loaded = await load()
    const address = `http://127.0.0.1:${String(loaded.webServer.port)}/api/market/contracts`
    const response = await fetch(`${address}?page=2&pageSize=20`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const page = await response.json() as MarketPage
    expect(page).toMatchObject({ page: 2, pageSize: 20, total: 55, totalPages: 3, view: 'contracts',
      summary: { total: 55, up: 27, down: 27 }, sources: snapshot.sources, updatedAt: 123 })
    expect(page.contracts.map(row => row.symbol)).toEqual(Array.from({ length: 20 }, (_, index) => `C${String(index + 20).padStart(2, '0')}USDT`))
    expect(reads).toBe(1)
    const last = await (await fetch(`${address}?page=999&pageSize=20`)).json() as MarketPage
    expect(last.page).toBe(3)
    expect(last.contracts).toHaveLength(15)
    expect(reads).toBe(2)
    const head = await fetch(address, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(reads).toBe(3)
    const post = await fetch(address, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
    expect(reads).toBe(3)
    failure = new Error('上游内部拒绝。')
    const failed = await fetch(address)
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: '行情快照暂时无法读取，请稍后重试。' })
    const entry = [...loaded.loader.entries()].find(row => row.options.id === 'market-web')
    await entry?.fiber?.dispose()
    expect((await fetch(address)).status).toBe(404)
    const remove = loaded.webServer.register({ kind: 'exact', path: '/api/market/contracts', handler: (_req, res) => { res.end('替换后分页路由') } })
    expect(await (await fetch(address)).text()).toBe('替换后分页路由')
    remove()
  })

  it.each(['page=0', 'page=1&page=2', 'pageSize=10', 'view=invalid', 'product=spot', 'sort=volume', 'order=invalid', 'unknown=1'])(
    '非法查询在读取共享服务之前返回中文400：%s', async (query) => {
      const loaded = await load()
      const response = await fetch(`http://127.0.0.1:${String(loaded.webServer.port)}/api/market/contracts?${query}`)
      expect(response.status).toBe(400)
      expect(await response.text()).toContain('"error":"行情查询参数')
      expect(reads).toBe(0)
    },
  )
})
