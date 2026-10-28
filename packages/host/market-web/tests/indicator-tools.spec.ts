/** 原生指标工具通过真实工具运行时校验模型参数、身份、完整响应和生命周期。 */
import { Buffer } from 'node:buffer'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import type { CandleInterval, MarketCandle, MarketContractId, MarketDepthUpdateId } from '@deepseek-ai/dsh-host-market-binance'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/indicator-tools.ts'
import { loadIndicatorQueryFrame } from '../src/indicator-query-data.ts'
import type { IndicatorQueryBundle } from '../src/indicator-query-types.ts'
import type { IndicatorFrame } from '../src/indicators/types.ts'
import { indicatorDefinitions } from '../src/indicators/catalog.ts'

vi.mock('../src/indicator-query-data.ts', () => ({ loadIndicatorQueryFrame: vi.fn() }))
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

const config = { inputCandles: 64, maxCandles: 200, warmupCandles: 80, maxRegions: 40,
  analytics: { maxTrades: 1000, maxTradePages: 2, maxTradeWindowMs: 3_600_000, maxCells: 1000 },
  maxIndicators: 8, maxSamples: 50, maxResponseBytes: 131072, requestTimeoutMs: 30_000 } satisfies plugin.Config
const args = { symbol: 'BTCUSDT', interval: '1m', indicators: [{ id: 'volume' }], limit: 2, closedOnly: false }
const catalogArgs = { category: 'all', availability: 'all' }
const intervals: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']

function frame(symbol = 'BTCUSDT', close = 110): IndicatorFrame {
  const candles: MarketCandle[] = Array.from({ length: 64 }, (_, index) => ({
    openTime: index * 60_000, closeTime: (index + 1) * 60_000 - 1, open: 100, high: close + index + 2, low: 90,
    close: close + index, volume: { value: index + 1, unit: 'BTC', kind: 'base-asset' },
    quoteVolume: { value: (index + 1) * close, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
  }))
  return { market: { product: 'usdm', symbol, interval: '1m', updatedAt: 3_810_000,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 3_810_000, error: null },
    contract: { id: brandString<MarketContractId>(`usdm:${symbol}`), product: 'usdm', symbol, pair: symbol,
      baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null },
    candles }, history: [], historyStatus: 'ready', historyError: null, sources: [], now: 3_810_000, generation: 1 }
}

async function setup(options: Partial<plugin.Config> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const market = {}
  ctx.provide('tradingMarket', market)
  const loader = vi.mocked(loadIndicatorQueryFrame).mockReset().mockResolvedValue(frame())
  const fiber = await ctx.plugin(plugin, { ...config, ...options })
  const session = Session.create(SessionId('indicator-agent'))
  const agent: Agent = { id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal) }
  const unregister = ctx.agents.register(agent)
  const call = (parameters: unknown = args, caller: Agent | null = agent, signal = new AbortController().signal, name = 'paper_indicators') => ctx.tools.execute({
    name, arguments: parameters, callId: ToolCallId('indicator-call'), signal, ...caller === null ? {} : { agent: caller },
  })
  return { ctx, fiber, loader, market, agent, unregister, call }
}

function valueOf(result: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['call']>>): IndicatorQueryBundle {
  if (result.isError) throw new Error(JSON.stringify(result.content))
  return result.value as IndicatorQueryBundle
}

describe('原生指标工具', () => {
  it('配置所有部署字段均必填，数值必须为正整数，基础窗口不能超过总容量', () => {
    expect(plugin.Config(config)).toEqual(config)
    for (const key of Object.keys(config)) {
      const missing = Object.fromEntries(Object.entries(config).filter(([name]) => name !== key))
      expect(() => plugin.Config(missing)).toThrow()
    }
    for (const key of Object.keys(config.analytics)) {
      const { [key]: omitted, ...missing } = config.analytics
      expect(omitted).toBeDefined()
      expect(() => plugin.Config({ ...config, analytics: missing })).toThrow()
    }
    for (const value of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => plugin.Config({ ...config, maxResponseBytes: value })).toThrow()
    }
    expect(() => { plugin.apply(new Context(), { ...config, inputCandles: config.maxCandles + 1 }) }).toThrow('inputCandles不得超过maxCandles')
  })

  it('返回完整封闭结构、最近数值及真实来源元数据，以JSON文本完整渲染', async () => {
    const { call, loader, market, ctx } = await setup()
    const result = await call()
    const value = valueOf(result)
    expect(value).toMatchObject({ symbol: 'BTCUSDT', product: 'usdm', interval: '1m', observedAt: 3_810_000,
      sourceStatus: 'ready', sourceError: null, historyStart: 0, inputCandles: 64, closedOnly: false,
      indicators: [{ id: 'volume', algorithmVersion: 1, placement: 'pane', status: 'ready', reason: null,
        resolvedParameters: [], unit: 'BTC', anchorTime: null, truncated: true,
        data: { series: [{ key: 'volume', type: 'histogram', points: { total: 64, truncated: true, items: [
          { openTime: 3_720_000, value: 63, confirmedAt: 3_780_000, confirmed: true, candleClosed: true },
          { openTime: 3_780_000, value: 64, confirmedAt: 3_840_000, confirmed: false, candleClosed: false },
        ] } }], regions: { items: [], total: 0, truncated: false }, candles: { items: [], total: 0, truncated: false },
        directions: { items: [], total: 0, truncated: false }, markers: { items: [], total: 0, truncated: false },
        segments: { items: [], total: 0, truncated: false }, zones: { items: [], total: 0, truncated: false },
        structure: [], heatmap: null, profile: null, summaries: { items: [], total: 0, truncated: false } } }],
    })
    expect(Object.keys(value).sort()).toEqual(['closedOnly', 'historyStart', 'indicators', 'inputCandles', 'interval', 'observedAt', 'product', 'sourceError', 'sourceStatus', 'symbol'])
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(value) }])
    expect(loader).toHaveBeenCalledExactlyOnceWith(market, { symbol: 'BTCUSDT', interval: '1m', closedOnly: false },
      [expect.objectContaining({ kind: 'volume', parameters: {} })], config, expect.any(AbortSignal))
    expect(ctx.tools.get('paper_indicators')?.output.schema).toMatchObject({ type: 'object', additionalProperties: false,
      properties: { indicators: { type: 'array', items: { type: 'object', additionalProperties: false } } } })
    expect(ctx.tools.get('paper_indicators')?.presentCall?.(args)).toEqual({ card: 'generic', title: '读取公开合约指标', kind: 'read', rawInput: args })
    expect(ctx.tools.get('paper_indicators')?.presentCall?.(null)).toBeUndefined()
  })

  it('目录复用全部共享入口和默认参数，并清楚保留待接入原因', async () => {
    const { call, loader, ctx } = await setup()
    const result = await call(catalogArgs, undefined, undefined, 'paper_indicator_catalog')
    if (result.isError) throw new Error(JSON.stringify(result.content))
    const text = JSON.stringify(result.value)
    expect(text).toContain('macd')
    expect(text).toContain('liquidation-heatmap')
    expect(result.value).toMatchObject({ entries: indicatorDefinitions.map(definition => ({ id: definition.id, name: definition.name,
      category: definition.category, availability: definition.availability === 'available' ? 'available' : 'pending', reason: definition.reason })) })
    expect(indicatorDefinitions).toHaveLength(101)
    expect(new Set(indicatorDefinitions.map(definition => definition.id)).size).toBe(101)
    expect(indicatorDefinitions.filter(definition => definition.availability === 'available')).toHaveLength(75)
    expect(indicatorDefinitions.filter(definition => definition.availability !== 'available')).toHaveLength(26)
    expect(result.content).toEqual([{ type: 'text', text }])
    expect(loader).not.toHaveBeenCalled()
    expect(ctx.tools.get('paper_indicator_catalog')?.output.schema).toMatchObject({ additionalProperties: false })
    const pending = await call({ category: 'featured', availability: 'pending' }, undefined, undefined, 'paper_indicator_catalog')
    if (pending.isError) throw new Error(JSON.stringify(pending.content))
    const pendingValue = pending.value as { entries: { id: string; name: string; reason: string | null; parameters: unknown[] }[] }
    const definition = indicatorDefinitions.find(item => item.id === 'liquidation-heatmap')
    const entry = pendingValue.entries.find(item => item.id === definition?.id)
    expect(entry).toMatchObject({ id: 'liquidation-heatmap', name: definition?.name,
      category: 'featured', availability: 'pending', reason: definition?.reason, parameters: [] })
    expect(entry?.reason?.length).toBeGreaterThan(0)
  })

  it('合并部分参数覆盖后返回解析参数，经典和特色计算共用一次装配', async () => {
    const { call, loader } = await setup()
    const value = valueOf(await call({ ...args, indicators: [{ id: 'macd', parameters: [{ name: 'fast', value: 5 }] },
      { id: 'boll' }, { id: 'kdj' }, { id: 'supertrend' }] }))
    expect(value.indicators.map(indicator => indicator.id)).toEqual(['macd', 'boll', 'kdj', 'supertrend'])
    expect(value.indicators[0]?.resolvedParameters).toEqual([{ name: 'fast', value: 5 }, { name: 'slow', value: 26 }, { name: 'signal', value: 9 }])
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it.each(intervals)('接受币安原生周期%s', async (interval) => {
    const { call, loader } = await setup()
    expect((await call({ ...args, interval })).isError).toBe(false)
    expect(loader.mock.calls[0]?.[1].interval).toBe(interval)
  })

  it.each([
    { ...args, symbol: 'btcusdt' }, { ...args, symbol: 'BTCUSDT\n' }, { ...args, symbol: 'X'.repeat(81) },
    { ...args, interval: '1s' }, { ...args, limit: 0 }, { ...args, limit: 51 }, { ...args, limit: 1.5 },
    { ...args, closedOnly: undefined }, { ...args, product: 'coinm' }, { ...args, actor: 'forged' },
    { ...args, indicators: [] }, { ...args, indicators: Array.from({ length: 9 }, () => ({ id: 'volume' })) },
    { ...args, indicators: [{ id: 'volume' }, { id: 'volume' }] },
    { ...args, indicators: [{ id: 'macd', extra: true }] },
    { ...args, indicators: [{ id: 'macd', parameters: [{ name: 'fast', value: 5, extra: true }] }] },
    { ...args, indicators: [{ id: 'macd', parameters: [{ name: 'fast', value: 5 }, { name: 'fast', value: 6 }] }] },
    { ...args, indicators: [{ id: 'macd', parameters: [{ name: 'fast', value: 26 }] }] },
    { ...args, indicators: [{ id: 'macd', parameters: [{ name: 'fast', value: '5' }] }] },
    { ...args, indicators: [{ id: 'volume', parameters: [{ name: 'invented', value: 1 }] }] },
  ])('请求网络前拒绝非法查询%j', async (parameters) => {
    const { call, loader } = await setup()
    expect((await call(parameters)).isError).toBe(true)
    expect(loader).not.toHaveBeenCalled()
  })

  it.each(['liquidation-heatmap', 'does-not-exist'])('拒绝未开放或未知id %s，并引导查询目录', async (id) => {
    const { call, loader } = await setup()
    const result = await call({ ...args, indicators: [{ id }] })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('paper_indicator_catalog')
    expect(loader).not.toHaveBeenCalled()
  })

  it('目录拒绝缺失筛选、非法筛选及身份覆盖参数', async () => {
    const { call, loader } = await setup()
    for (const parameters of [{}, { category: 'all', availability: 'ready' }, { ...catalogArgs, agentId: 'forged' }]) {
      expect((await call(parameters, undefined, undefined, 'paper_indicator_catalog')).isError).toBe(true)
    }
    expect(loader).not.toHaveBeenCalled()
  })

  it('两个只读工具都要求当前注册的真实Agent对象', async () => {
    const { call, loader, agent, unregister } = await setup()
    for (const [name, parameters] of [['paper_indicators', args], ['paper_indicator_catalog', catalogArgs]] as const) {
      for (const caller of [null, { ...agent }]) {
        const result = await call(parameters, caller, undefined, name)
        expect(result.isError).toBe(true)
        expect(JSON.stringify(result.content)).toContain('当前已注册的真实智能体')
      }
    }
    await unregister()
    expect((await call(args, agent)).isError).toBe(true)
    expect(loader).not.toHaveBeenCalled()
  })

  it.each(['disabled', 'loading', 'stale', 'error'] as const)('来源%s不冒充ready，保留错误和采集时间', async (status) => {
    const { call, loader } = await setup()
    const input = frame()
    loader.mockResolvedValueOnce({ ...input, market: { ...input.market, source: { ...input.market.source, status, error: '来源失败' } } })
    const value = valueOf(await call())
    expect(value).toMatchObject({ observedAt: input.now, sourceStatus: status, sourceError: '来源失败' })
    expect(value.indicators[0]?.status).not.toBe('ready')
  })

  it('closedOnly传递到装配并只保留已确认的数值', async () => {
    const { call, loader } = await setup()
    const value = valueOf(await call({ ...args, closedOnly: true }))
    expect(loader.mock.calls[0]?.[1].closedOnly).toBe(true)
    expect(value.indicators[0]?.data.series[0]?.points.items.every(point => point.confirmed)).toBe(true)
    expect(value.indicators[0]?.data.series[0]?.points.total).toBe(63)
  })

  it('每次查询独立引擎，跨合约不会继承OBV锚点或递推状态', async () => {
    const { call, loader } = await setup()
    const first = frame()
    const second = frame('ETHUSDT', 200)
    loader.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(first)
    const query = { ...args, indicators: [{ id: 'obv' }] }
    const before = valueOf(await call(query))
    await call({ ...query, symbol: 'ETHUSDT' })
    const after = valueOf(await call(query))
    expect(after).toEqual(before)
  })

  it('盘口和期权只使用自己的真实观察时间，较晚请求完成时间不会晋升基础形成柱', async () => {
    const { call, loader } = await setup()
    const input = frame()
    const depthTime = input.now + 10_000
    const optionTime = depthTime + 5000
    const depthKinds = ['large-orders', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions']
    loader.mockResolvedValueOnce({ ...input, supplemental: {
      depth: { status: 'ready', error: null, generation: 1, data: { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
        startedAt: depthTime - 5000, sampleIntervalMs: 5000, updatedAt: input.now + 1_000_000,
        snapshots: [depthTime - 5000, depthTime].map(observedAt => ({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
          observedAt, exchangeTime: null, updateId: brandNumber<MarketDepthUpdateId>(observedAt),
          bids: [{ price: 172, quantity: 1000 }], asks: [{ price: 174, quantity: 2000 }] })) } },
      options: { status: 'ready', error: null, generation: 1, data: { underlying: 'BTC', quoteAsset: 'USDT', expiryDate: 86_400_000,
        observedAt: optionTime, contracts: [
          { symbol: 'BTC-170-CALL', strike: 170, side: 'CALL', openInterest: 1, expiryDate: 86_400_000, unit: 1 },
          { symbol: 'BTC-180-PUT', strike: 180, side: 'PUT', openInterest: 2, expiryDate: 86_400_000, unit: 1 },
        ] } },
    } })
    const value = valueOf(await call({ ...args, indicators: [{ id: 'volume' }, ...depthKinds.map(id => ({ id })), { id: 'max-pain' }], limit: 50 }))
    expect(value.observedAt).toBe(input.now)
    expect(value.indicators[0]?.data.series[0]?.points.items.at(-1)).toMatchObject({ confirmed: false, candleClosed: false })
    for (const kind of depthKinds) {
      const indicator = value.indicators.find(item => item.id === kind)
      expect(indicator?.status).toBe('ready')
      const present = indicator?.data.profile !== null || indicator?.data.heatmap !== null
        || (indicator?.data.series[0]?.points.items.length ?? 0) > 0
      expect(present).toBe(true)
    }
    expect(value.indicators.find(item => item.id === 'max-pain')?.data.series[0]?.points.items)
      .toMatchObject([{ openTime: 3_780_000, value: 180, confirmedAt: optionTime, confirmed: true, candleClosed: false }])
    expect(value.indicators.find(item => item.id === 'orderbook-profile')?.data.profile?.observedAt).toBe(depthTime)
    expect(value.indicators.find(item => item.id === 'orderbook-profile')?.data.profile?.to).toBe(depthTime)
  })

  it('高周期缓存快照停留在收盘前，基础观测越过收盘也不会升级其形成柱', async () => {
    const { call, loader } = await setup()
    const input = frame()
    const candle = { ...input.market.candles[0]!, closeTime: 3_599_999 }
    const source = { interval: '1h' as const, status: 'ready' as const, candles: [candle], observedAt: 3_599_000, error: null }
    const observed = { ...input, sources: [source] }
    loader.mockResolvedValueOnce(observed).mockResolvedValueOnce(observed)
    const query = { ...args, indicators: [{ id: 'higher-candles', parameters: [{ name: 'period', value: '1h' }] }] }
    const live = valueOf(await call(query))
    expect(live.observedAt).toBe(input.now)
    expect(live.indicators[0]?.data.candles.items).toMatchObject([{ confirmedAt: 3_600_000, confirmed: false, candleClosed: false }])
    const closed = valueOf(await call({ ...query, closedOnly: true }))
    expect(closed.indicators[0]?.data.candles).toEqual({ items: [], total: 0, truncated: false })
  })

  it('现货缓存尚未越过收盘，较新的合约快照不能确认现货成交额差', async () => {
    const { call, loader } = await setup()
    const input = frame()
    const observed: IndicatorFrame = { ...input, supplemental: { spot: { status: 'ready', error: null, generation: 1,
      data: { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', updatedAt: 3_770_000,
        candles: input.market.candles.map((candle, index) => ({ ...candle,
          takerBuyQuoteVolume: { value: (index + 1) * 66, unit: 'USDT', kind: 'quote-asset' } })) } } } }
    loader.mockResolvedValueOnce(observed).mockResolvedValueOnce(observed)
    const query = { ...args, indicators: [{ id: 'spot-net-inflow' }, { id: 'volume' }] }
    const live = valueOf(await call(query))
    expect(live.indicators[0]?.data.series[0]?.points.items.find(point => point.openTime === 3_720_000)?.confirmed).toBe(false)
    expect(live.indicators[0]?.data.series[0]?.points.items.at(-1)).toMatchObject({
      openTime: 3_720_000, value: 1386, confirmedAt: 3_780_000, confirmed: false, candleClosed: true,
    })
    expect(live.indicators[1]?.data.series[0]?.points.items[0]).toMatchObject({ openTime: 3_720_000, confirmed: true, candleClosed: true })
    const closed = valueOf(await call({ ...query, closedOnly: true }))
    expect(closed.indicators[0]?.data.series[0]?.points.total).toBe(62)
    expect(closed.indicators[0]?.data.series[0]?.points.items.at(-1)).toMatchObject({ openTime: 3_660_000, confirmed: true })
  })

  it('完整JSON content按UTF8精确限额，超出一字节明确建议减少指标或limit', async () => {
    const initial = await setup()
    const input = frame()
    const unicode = { ...input, market: { ...input.market, source: { ...input.market.source, error: '真实来源提示：中文字符' } } }
    initial.loader.mockResolvedValueOnce(unicode)
    const result = await initial.call()
    const bytes = Buffer.byteLength(JSON.stringify(result.content), 'utf8')
    expect(bytes).toBeGreaterThan(JSON.stringify(result.content).length)
    const exact = await setup({ maxResponseBytes: bytes })
    exact.loader.mockResolvedValueOnce(unicode)
    expect((await exact.call()).isError).toBe(false)
    const small = await setup({ maxResponseBytes: bytes - 1 })
    small.loader.mockResolvedValueOnce(unicode)
    const rejected = await small.call()
    expect(rejected.isError).toBe(true)
    expect(JSON.stringify(rejected.content)).toContain('减少指标数量或limit')
    const catalog = await setup({ maxResponseBytes: 100 })
    expect((await catalog.call(catalogArgs, undefined, undefined, 'paper_indicator_catalog')).isError).toBe(true)
  })

  it('调用取消和超时传入装配，并等待装配退出', async () => {
    const { call, loader } = await setup({ requestTimeoutMs: 15 })
    const cancelled = new AbortController()
    let upstream: AbortSignal | undefined
    loader.mockImplementationOnce(async (_market, _request, _instances, _config, signal) => {
      upstream = signal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('查询取消', { cause: signal.reason })) }, { once: true })
      })
    })
    const pending = call(args, undefined, cancelled.signal)
    await vi.waitFor(() => { expect(upstream).toBeDefined() })
    cancelled.abort(new Error('用户取消'))
    expect((await pending).isError).toBe(true)
    expect(upstream?.aborted).toBe(true)
    loader.mockImplementationOnce(async (_market, _request, _instances, _config, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('查询超时', { cause: signal.reason })) }, { once: true })
    }))
    expect(JSON.stringify((await call()).content)).toContain('超时')
  })

  it('卸载同步移除贡献、中止请求并等待在途装配收尾', async () => {
    const { ctx, call, fiber, loader } = await setup()
    let finish: (() => void) | undefined
    let upstream: AbortSignal | undefined
    loader.mockImplementationOnce(async (_market, _request, _instances, _config, signal) => {
      upstream = signal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { finish = () => { reject(new Error('插件卸载', { cause: signal.reason })) } }, { once: true })
      })
    })
    const pending = call()
    await vi.waitFor(() => { expect(upstream).toBeDefined() })
    let disposed = false
    const disposal = fiber.dispose().then(() => { disposed = true })
    await vi.waitFor(() => { expect(upstream?.aborted).toBe(true) })
    expect(ctx.tools.schemas()).toEqual([])
    expect(disposed).toBe(false)
    finish?.()
    await disposal
    expect((await pending).isError).toBe(true)
    expect(disposed).toBe(true)
  })
})
