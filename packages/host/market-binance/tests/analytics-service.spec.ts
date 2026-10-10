import { Context } from '@deepseek-ai/cordis'
import { setImmediate as nextEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TradingMarket, { Config } from '../src/index.ts'
import type { MarketAggregateTradeId } from '../src/analytics-types.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const contract = {
  symbol: 'BTCUSDT', pair: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
  contractType: 'PERPETUAL', underlyingType: 'COIN', underlyingSubType: [],
}
const depthBody = { lastUpdateId: 1, T: 1000, bids: [['99', '2']], asks: [['101', '3']] }
const tradeBody = [{ a: 10, p: '100', q: '2', f: 1, l: 2, T: 1000, m: false }]
const request = { product: 'usdm', symbol: 'BTCUSDT' } as const
const signal = () => new AbortController().signal
const spotRequest = { symbol: 'BTCUSDT', interval: '1m', limit: 100 } as const
const optionRequest = { underlying: 'BTC', expiryRank: 1 } as const
const optionInfo = {
  optionContracts: [{ baseAsset: 'BTC', quoteAsset: 'USDT', underlying: 'BTCUSDT', settleAsset: 'USDT' }],
  optionSymbols: [{ symbol: 'BTC-261225-85000-C', expiryDate: Date.UTC(2026, 11, 25, 8), side: 'CALL',
    strikePrice: '85000', underlying: 'BTCUSDT', unit: 1, quoteAsset: 'USDT', status: 'TRADING' }],
}

function settings(overrides: Partial<Config> = {}): Config {
  return Config({
    usdmBaseUrl: 'https://future.test', coinmBaseUrl: 'https://coin.test',
    spotBaseUrl: 'https://spot.test', optionsBaseUrl: 'https://options.test',
    markets: ['usdm'], timeoutMs: 1000, refreshIntervalMs: 60000,
    cacheTtlMs: 10000, candleCacheTtlMs: 3000, candleCacheMaxEntries: 64,
    analyticsCacheTtlMs: 3000, analyticsCacheMaxEntries: 64,
    bookSampleIntervalMs: 5000, bookSampleMaxEntries: 120, bookMarketMaxEntries: 16,
    ...overrides,
  })
}

async function mount(overrides: Partial<Config> = {}) {
  const ctx = new Context()
  const fiber = await ctx.plugin(TradingMarket, settings(overrides))
  cleanup.push(async () => { await ctx.fiber.dispose() })
  return { service: ctx.tradingMarket, fiber }
}

function upstream(custom?: (url: URL, init?: RequestInit) => Promise<Response> | Response, contracts = [contract]) {
  const calls: URL[] = []
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push(url)
    if (url.pathname === '/fapi/v1/exchangeInfo') return Response.json({ symbols: contracts })
    if (url.pathname === '/fapi/v1/ticker/24hr') return Response.json([])
    if (custom) return custom(url, init)
    return Response.json(url.pathname.endsWith('/depth') ? depthBody : tradeBody)
  })
  vi.stubGlobal('fetch', fetcher)
  return { calls, fetcher }
}

describe('免费公开数据服务', () => {
  it('盘口使用美元本位公开GET，固定1000档并保留首次采样时间', async () => {
    const target = upstream()
    const { service } = await mount()
    const result = await service.depth(request, signal())
    expect(result).toMatchObject({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', sampleIntervalMs: 5000 })
    expect(result.snapshots).toHaveLength(1)
    expect(result.startedAt).toBe(result.snapshots[0]?.observedAt)
    expect(target.calls.at(-1)?.href).toBe('https://future.test/fapi/v1/depth?symbol=BTCUSDT&limit=1000')
    expect(target.fetcher.mock.calls.every(([, init]) => init?.method === 'GET' && init.credentials === 'omit')).toBe(true)
  })

  it('盘口共享最短采样周期，同更新编号不制造新历史，容量裁剪不改startedAt', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    let update = 1
    const target = upstream(() => Response.json({ ...depthBody, lastUpdateId: update }))
    const { service } = await mount({ bookSampleMaxEntries: 2 })
    const first = await service.depth(request, signal())
    now.mockReturnValue(104999)
    expect(await service.depth(request, signal())).toEqual(first)
    now.mockReturnValue(105000)
    const duplicate = await service.depth(request, signal())
    expect(duplicate.snapshots).toEqual(first.snapshots)
    expect(duplicate.updatedAt).toBe(105000)
    now.mockReturnValue(109999)
    await service.depth(request, signal())
    expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(2)
    update = 2
    now.mockReturnValue(110000)
    await service.depth(request, signal())
    update = 3
    now.mockReturnValue(115000)
    const trimmed = await service.depth(request, signal())
    expect(trimmed.snapshots.map(sample => sample.updateId)).toEqual([2, 3])
    expect(trimmed.startedAt).toBe(100000)
  })

  it('聚合成交保留主动方向，显式时间与编号分页请求彼此区分且仅缓存成功结果', async () => {
    const target = upstream()
    const { service } = await mount()
    const now = Date.now()
    const first = await service.aggregateTrades({ ...request, startTime: now - 1000, endTime: now }, signal())
    expect(first.trades[0]).toMatchObject({ id: 10, price: 100, quantity: 2, buyerMaker: false })
    expect(await service.aggregateTrades({ ...request, startTime: now - 1000, endTime: now }, signal())).toEqual(first)
    await service.aggregateTrades({ ...request, fromId: 10 as MarketAggregateTradeId }, signal())
    const paths = target.calls.filter(url => url.pathname.endsWith('/aggTrades')).map(url => url.pathname + url.search)
    expect(paths).toEqual([
      `/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1000&startTime=${now - 1000}&endTime=${now}`,
      '/fapi/v1/aggTrades?symbol=BTCUSDT&limit=1000&fromId=10',
    ])
  })

  it.each([
    { startTime: 0 }, { endTime: 1 }, { startTime: -1, endTime: 2 }, { startTime: 2, endTime: 1 },
    { startTime: 1, endTime: 3_600_001 }, { startTime: 1, endTime: 2, fromId: 10 as MarketAggregateTradeId },
    { fromId: -1 as MarketAggregateTradeId },
  ])('非法逐笔分页不发送网络请求 %j', async (page) => {
    const target = upstream()
    const { service } = await mount()
    await expect(service.aggregateTrades({ ...request, ...page }, signal())).rejects.toThrow()
    expect(target.calls).toHaveLength(0)
  })

  it('超出48小时的成交时间区间拒绝读取', async () => {
    const target = upstream()
    const { service } = await mount()
    const now = Date.now()
    await expect(service.aggregateTrades({ ...request, startTime: now - 172_800_001, endTime: now - 172_800_000 }, signal())).rejects.toThrow('48')
    expect(target.calls).toHaveLength(0)
  })

  it('未启用、币本位及未知完整合约都有明确错误', async () => {
    upstream()
    const { service } = await mount()
    await expect(service.depth({ ...request, product: 'coinm' }, signal())).rejects.toMatchObject({ code: 'unsupported' })
    await expect(service.aggregateTrades({ ...request, product: 'coinm' }, signal())).rejects.toMatchObject({ code: 'unsupported' })
    await expect(service.depth({ ...request, symbol: 'BTC' }, signal())).rejects.toMatchObject({ code: 'not-found' })
    const disabled = await mount({ markets: [] })
    await expect(disabled.service.depth(request, signal())).rejects.toMatchObject({ code: 'disabled' })
  })

  it('一个消费者取消只取消自己的HTTP，其他同查询继续成功', async () => {
    let attempts = 0
    upstream((_url, init) => {
      attempts++
      if (attempts > 1) return Response.json(depthBody)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('独立取消')) }, { once: true })
      })
    })
    const { service } = await mount()
    const controller = new AbortController()
    const canceled = service.depth(request, controller.signal).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(attempts).toBe(1) })
    const other = service.depth(request, signal())
    controller.abort(new Error('独立取消'))
    expect(await canceled).toMatchObject({ message: '独立取消' })
    expect((await other).snapshots).toHaveLength(1)
  })

  it('卸载等待忽略abort的迟到请求并拒绝发布结果和后续读取', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    upstream(async () => { await gate; return Response.json(depthBody) })
    const { service, fiber } = await mount()
    const pending = service.depth(request, signal()).catch((error: unknown) => error)
    await nextEventLoop()
    let settled = false
    const disposal = fiber.dispose().then(() => { settled = true })
    await nextEventLoop()
    try { expect(settled).toBe(false) } finally { release() }
    await disposal
    expect(await pending).toBeInstanceOf(Error)
    await expect(service.depth(request, signal())).rejects.toThrow('已卸载')
  })

  it('现货使用独立主机且先验证相同完整代码元数据，成功缓存含历史结束时间', async () => {
    const row = [1000, '100', '120', '90', '110', '2', 1999, '210', 3, '1', '100', '0']
    const target = upstream(url => Response.json(url.pathname.endsWith('/exchangeInfo') ? { symbols: [contract] } : [row]))
    const { service } = await mount()
    const first = await service.spotCandles({ ...spotRequest, endTime: 2000 }, signal())
    expect(first).toMatchObject({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT' })
    expect(first.candles[0]?.takerBuyQuoteVolume?.value).toBe(100)
    expect(await service.spotCandles({ ...spotRequest, endTime: 2000 }, signal())).toEqual(first)
    expect(target.calls.map(url => url.href)).toEqual([
      'https://spot.test/api/v3/exchangeInfo?symbol=BTCUSDT',
      'https://spot.test/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=100&endTime=2000',
    ])
  })

  it('未知现货交易对不猜资产、不继续读取K线且失败不缓存', async () => {
    const target = upstream(() => Response.json({ symbols: [] }))
    const { service } = await mount()
    for (let i = 0; i < 2; i++) await expect(service.spotCandles(spotRequest, signal())).rejects.toMatchObject({ code: 'not-found' })
    expect(target.calls).toHaveLength(2)
    expect(target.calls.every(url => url.pathname.endsWith('/exchangeInfo'))).toBe(true)
  })

  it.each([{ limit: 0 }, { limit: 1001 }, { limit: 1.5 }, { endTime: -1 }])('现货公开接口分页上限提前拒绝 %j', async (page) => {
    const target = upstream()
    const { service } = await mount()
    await expect(service.spotCandles({ ...spotRequest, ...page }, signal())).rejects.toThrow('分页')
    expect(target.calls).toHaveLength(0)
  })

  it('期权先选择实际到期日再读取同标的OI，未公布持仓保持null且成功可缓存', async () => {
    const target = upstream(url => Response.json(url.pathname.endsWith('/exchangeInfo') ? optionInfo : []))
    const { service } = await mount()
    const first = await service.optionChain(optionRequest, signal())
    expect(first).toMatchObject({ underlying: 'BTC', quoteAsset: 'USDT', expiryDate: Date.UTC(2026, 11, 25, 8) })
    expect(first.contracts[0]?.openInterest).toBeNull()
    expect(await service.optionChain(optionRequest, signal())).toEqual(first)
    expect(target.calls.map(url => url.href)).toEqual([
      'https://options.test/eapi/v1/exchangeInfo',
      'https://options.test/eapi/v1/openInterest?underlyingAsset=BTC&expiration=261225',
    ])
  })

  it.each([0, 6, 1.5])('期权到期顺序不得超出已支持范围 %s', async (expiryRank) => {
    const target = upstream()
    const { service } = await mount()
    await expect(service.optionChain({ ...optionRequest, expiryRank }, signal())).rejects.toThrow('1 至 5')
    expect(target.calls).toHaveLength(0)
  })

  it('公开成功缓存严格到期并按所有查询共享容量淘汰', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    const target = upstream()
    const { service } = await mount({ analyticsCacheTtlMs: 10, analyticsCacheMaxEntries: 1 })
    const first = await service.aggregateTrades(request, signal())
    now.mockReturnValue(100009)
    expect(await service.aggregateTrades(request, signal())).toBe(first)
    now.mockReturnValue(100010)
    expect(await service.aggregateTrades(request, signal())).not.toBe(first)
    await service.aggregateTrades({ ...request, fromId: 11 as MarketAggregateTradeId }, signal())
    await service.aggregateTrades(request, signal())
    expect(target.calls.filter(url => url.pathname.endsWith('/aggTrades'))).toHaveLength(4)
  })

  it('零时限不复用公开查询且最新成交页没有伪造时间参数', async () => {
    const target = upstream()
    const { service } = await mount({ analyticsCacheTtlMs: 0 })
    await service.aggregateTrades(request, signal())
    await service.aggregateTrades(request, signal())
    expect(target.calls.filter(url => url.pathname.endsWith('/aggTrades')).map(url => url.search)).toEqual([
      '?symbol=BTCUSDT&limit=1000', '?symbol=BTCUSDT&limit=1000',
    ])
  })

  it('盘口失败期间不填充虚构历史', async () => {
    let failure = false
    const target = upstream(() => failure ? new Response(null, { status: 503 }) : Response.json(depthBody))
    const { service } = await mount({ bookMarketMaxEntries: 1, bookSampleIntervalMs: 1 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    const first = await service.depth(request, signal())
    now.mockReturnValue(100002)
    failure = true
    await expect(service.depth(request, signal())).rejects.toMatchObject({ code: 'unavailable' })
    failure = false
    const next = await service.depth(request, signal())
    expect(next.snapshots).toEqual(first.snapshots)
    expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(3)
  })

  it('盘口市场容量淘汰最久未读完整代码，重新订阅从真实新样本开始', async () => {
    const target = upstream(undefined, [contract, { ...contract, symbol: 'ETHUSDT', pair: 'ETHUSDT', baseAsset: 'ETH' }])
    const { service } = await mount({ bookMarketMaxEntries: 1 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    const first = await service.depth(request, signal())
    now.mockReturnValue(100001)
    expect((await service.depth({ ...request, symbol: 'ETHUSDT' }, signal())).baseAsset).toBe('ETH')
    now.mockReturnValue(100002)
    const next = await service.depth(request, signal())
    expect(next.startedAt).toBe(100002)
    expect(next.startedAt).not.toBe(first.startedAt)
    expect(next.snapshots).toHaveLength(1)
    expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(3)
  })

  it('已经取消的消费者不读取完成缓存或发送请求', async () => {
    const target = upstream()
    const { service } = await mount()
    await service.aggregateTrades(request, signal())
    const controller = new AbortController()
    controller.abort(new Error('已取消'))
    await expect(service.aggregateTrades(request, controller.signal)).rejects.toThrow('已取消')
    expect(target.calls.filter(url => url.pathname.endsWith('/aggTrades'))).toHaveLength(1)
  })

  it('网络错误使用中文unavailable，下一次立即重试而不缓存失败', async () => {
    let fail = true
    const target = upstream(() => {
      if (fail) { fail = false; throw new Error('offline') }
      return Response.json([])
    })
    const { service } = await mount()
    await expect(service.aggregateTrades(request, signal())).rejects.toThrow('公开行情请求失败')
    expect((await service.aggregateTrades(request, signal())).trades).toEqual([])
    expect(target.calls.filter(url => url.pathname.endsWith('/aggTrades'))).toHaveLength(2)
  })
})

describe('免费公开数据的显式部署配置', () => {
  it.each(['spotBaseUrl', 'optionsBaseUrl', 'analyticsCacheTtlMs', 'analyticsCacheMaxEntries',
    'bookSampleIntervalMs', 'bookSampleMaxEntries', 'bookMarketMaxEntries'])('缺少字段%s拒绝加载', (field) => {
    const incomplete = Object.fromEntries(Object.entries(settings()).filter(([key]) => key !== field))
    // @ts-expect-error 外部部署配置缺少必填字段。
    expect(() => Config(incomplete)).toThrow()
  })

  it.each(['spotBaseUrl', 'optionsBaseUrl'] as const)('新增%s同样拒绝凭证、路径、查询和错误地址', async (field) => {
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    for (const value of ['https://user:pass@example.test', 'https://example.test/path', 'https://example.test/?key=1', 'https://[']) {
      expect(() => new TradingMarket(ctx, Object.assign({}, settings(), { [field]: value }))).toThrow('根地址')
    }
  })
})

describe('盘口串行采样与期权到期切换', () => {
  it.each([false, true])('同一市场并发读取只产生一次采样请求（已有过期样本=%s）', async (seed) => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    let calls = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    upstream(async () => {
      calls++
      if (!seed || calls > 1) await gate
      return Response.json({ ...depthBody, lastUpdateId: calls })
    })
    const { service } = await mount()
    if (seed) { await service.depth(request, signal()); now.mockReturnValue(105000) }
    const first = service.depth(request, signal())
    const second = service.depth(request, signal())
    await nextEventLoop()
    try { expect(calls).toBe(seed ? 2 : 1) } finally { release() }
    const results = await Promise.all([first, second])
    expect(results[0]).toEqual(results[1])
    expect(results[0]?.snapshots).toHaveLength(seed ? 2 : 1)
  })

  it('队列中消费者取消立即返回，既不取消前方采样也不插入新样本', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const target = upstream(async () => { await gate; return Response.json(depthBody) })
    const { service } = await mount()
    const first = service.depth(request, signal())
    const controller = new AbortController()
    let secondSettled = false
    const second = service.depth(request, controller.signal).then(
      (value) => { secondSettled = true; return value },
      (error: unknown) => { secondSettled = true; return error },
    )
    await nextEventLoop()
    controller.abort(new Error('取消等待中的采样'))
    await nextEventLoop()
    try {
      expect(secondSettled).toBe(true)
      expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(1)
    } finally { release() }
    expect(await second).toMatchObject({ message: '取消等待中的采样' })
    expect((await first).snapshots).toHaveLength(1)
    expect((await service.depth(request, signal())).snapshots).toHaveLength(1)
  })

  it('前方请求失败后等待消费者独立重试，不继承他人的失败', async () => {
    let calls = 0
    upstream(() => {
      calls++
      return calls === 1 ? new Response(null, { status: 503 }) : Response.json(depthBody)
    })
    const { service } = await mount()
    const first = service.depth(request, signal()).catch((error: unknown) => error)
    const second = service.depth(request, signal())
    expect(await first).toMatchObject({ code: 'unavailable' })
    expect((await second).snapshots).toHaveLength(1)
    expect(calls).toBe(2)
  })

  it('卸载等待先前HTTP完全结束，并阻止排队消费者启动GET', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const target = upstream(async () => { await gate; return Response.json(depthBody) })
    const { service, fiber } = await mount()
    const first = service.depth(request, signal()).catch((error: unknown) => error)
    const second = service.depth(request, signal()).catch((error: unknown) => error)
    await nextEventLoop()
    let settled = false
    const disposal = fiber.dispose().then(() => { settled = true })
    await nextEventLoop()
    try {
      expect(settled).toBe(false)
      expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(1)
    } finally { release() }
    await disposal
    expect(await first).toBeInstanceOf(Error)
    expect(await second).toBeInstanceOf(Error)
    expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(1)
  })

  it.each([false, true])('OI读取跨到期边界时重试新链，旧链空OI不得错贴到下一期（旧OI非空=%s）', async (hasInterest) => {
    const expiry = Date.UTC(2026, 9, 11, 8)
    const now = vi.spyOn(Date, 'now').mockReturnValue(expiry - 1)
    const metadata = { ...optionInfo, optionSymbols: [
      { ...optionInfo.optionSymbols[0], symbol: 'BTC-261011-85000-C', expiryDate: expiry },
      { ...optionInfo.optionSymbols[0], symbol: 'BTC-261012-85000-C', expiryDate: expiry + 86_400_000 },
    ] }
    const target = upstream((url) => {
      if (url.pathname.endsWith('/exchangeInfo')) return Response.json(metadata)
      if (url.searchParams.get('expiration') === '261011') {
        now.mockReturnValue(expiry + 1)
        return Response.json(hasInterest ? [{
          symbol: 'BTC-261011-85000-C', sumOpenInterest: '1', sumOpenInterestUsd: '85000', timestamp: String(expiry - 1),
        }] : [])
      }
      return Response.json([{ symbol: 'BTC-261012-85000-C', sumOpenInterest: '2',
        sumOpenInterestUsd: '170000', timestamp: String(expiry + 1) }])
    })
    const { service } = await mount()
    const result = await service.optionChain(optionRequest, signal())
    expect(result).toMatchObject({ expiryDate: expiry + 86_400_000, observedAt: expiry + 1 })
    expect(result.contracts[0]?.openInterest).toBe(2)
    expect(target.calls.filter(url => url.pathname.endsWith('/openInterest')).map(url => url.searchParams.get('expiration')))
      .toEqual(['261011', '261012'])
  })

  it('markets为空时现货与期权同样禁用，不触发任何网络读取', async () => {
    const target = upstream()
    const { service } = await mount({ markets: [] })
    await expect(service.spotCandles(spotRequest, signal())).rejects.toMatchObject({ code: 'disabled' })
    await expect(service.optionChain(optionRequest, signal())).rejects.toMatchObject({ code: 'disabled' })
    expect(target.calls).toHaveLength(0)
  })

  it('到期顺序两次读取都变化时明确失败，不无限重试或缓存错链', async () => {
    const expiry = Date.UTC(2026, 9, 11, 8)
    const now = vi.spyOn(Date, 'now').mockReturnValue(expiry - 1)
    let reads = 0
    const metadata = { ...optionInfo, optionSymbols: [11, 12, 13].map(day => ({
      ...optionInfo.optionSymbols[0], symbol: `BTC-2610${day}-85000-C`, expiryDate: Date.UTC(2026, 9, day, 8),
    })) }
    const target = upstream((url) => {
      if (url.pathname.endsWith('/exchangeInfo')) return Response.json(metadata)
      reads++
      now.mockReturnValue(expiry + (reads - 1) * 86_400_000 + 1)
      return Response.json([])
    })
    const { service } = await mount()
    await expect(service.optionChain(optionRequest, signal())).rejects.toMatchObject({ code: 'unavailable' })
    expect(reads).toBe(2)
    expect(target.calls).toHaveLength(4)
  })

  it('等待消费者使用非Error取消原因时也不启动自己的HTTP', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const target = upstream(async () => { await gate; return Response.json(depthBody) })
    const { service } = await mount()
    const first = service.depth(request, signal())
    const controller = new AbortController()
    const second = service.depth(request, controller.signal).catch((error: unknown) => error)
    await nextEventLoop()
    controller.abort('等待取消')
    try { expect(await second).toBe('等待取消') } finally { release() }
    await first
    expect(target.calls.filter(url => url.pathname.endsWith('/depth'))).toHaveLength(1)
  })
})
