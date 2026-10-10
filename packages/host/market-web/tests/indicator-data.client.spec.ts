/** @vitest-environment jsdom */
/** 指标辅助采集的真实分页边界、共享来源和取消代次。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { IndicatorDataController } from '../src/web/indicator-data.ts'
import type { DetailQuery } from '../src/web/detail-data.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig } from '../src/indicators/types.ts'
import type { FreeDataClient } from '../src/web/free-data-controller.ts'

const minute = 60_000
const day = 86_400_000
const query: DetailQuery = { product: 'usdm', symbol: 'BTCUSDT', interval: '1m' }
const config: IndicatorRuntimeConfig = { maxCandles: 10_000, warmupCandles: 1000, maxRegions: 100 }
const style = { visible: true, colors: [], lineWidth: 1 as const }
const ma: IndicatorInstance = { ...style, kind: 'ma', parameters: { period1: 5, period2: 10, period3: 20 } }
const vwap: IndicatorInstance = { ...style, kind: 'vwap', parameters: {} }
const higher = (period: CandleInterval = '1d'): IndicatorInstance => ({ ...style, kind: 'higher-candles', parameters: { period } })
const previous = (period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance => ({ ...style, kind: 'previous-levels', parameters: { period } })
const mtfMacd = (timeframe: CandleInterval = '1h'): IndicatorInstance => ({ ...style, kind: 'mtf-macd', parameters: { timeframe, fast: 12, slow: 26, signal: 9 } })
const mtfTrend = (timeframe: CandleInterval = '1h'): IndicatorInstance => ({ ...style, kind: 'mtf-supertrend', parameters: { timeframe, period: 10, multiplier: 3 } })
const pivot = (period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance => ({ ...style, kind: 'pivots', parameters: { period } })
const keyLevels = (period: '1d' | '1w' | '1M' = '1d'): IndicatorInstance => ({ ...style, kind: 'key-levels', parameters: { period } })
const structure = (period1: CandleInterval = '1h', period2: CandleInterval = '4h', period3: CandleInterval = '1d'): IndicatorInstance =>
  ({ ...style, kind: 'multi-timeframe-structure', parameters: { period1, period2, period3, left: 3, right: 3 } })
function bar(openTime: number, duration = minute, close = 110): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 100, high: 120, low: 90, close,
    volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 1100, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
    takerBuyVolume: null, takerBuyQuoteVolume: null }
}
function market(candles: readonly MarketCandle[], identity: DetailQuery = query): MarketCandles {
  return { ...identity, candles, updatedAt: 1_800_000_000_000,
    contract: { id: `${identity.product}:${identity.symbol}` as MarketCandles['contract']['id'], product: identity.product, symbol: identity.symbol,
      pair: identity.symbol, baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
      category: 'COIN', labels: [], ticker: null },
    source: { product: identity.product, name: '币安', status: 'ready', lastSuccessfulAt: 1_800_000_000_000, error: null } }
}
const rows = (start: number, count: number, duration = minute): MarketCandle[] =>
  Array.from({ length: count }, (_, index) => bar(start + index * duration, duration))
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status })
let controller: IndicatorDataController | undefined
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { controller?.dispose(); controller = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
function mount(fetcher: typeof fetch, options: Partial<IndicatorRuntimeConfig> = {}, identity = query) {
  vi.stubGlobal('fetch', fetcher)
  const frames: IndicatorFrame[] = []
  controller = new IndicatorDataController(identity, { ...config, ...options }, (frame) => { frames.push(frame) }, document)
  return { controller, frames, last: () => frames.at(-1)! }
}
async function flush() { await vi.advanceTimersByTimeAsync(0) }
function pending() {
  const requests: { input: string; signal: AbortSignal; resolve: (value: Response) => void; reject: (error: unknown) => void }[] = []
  const fetcher = vi.fn<typeof fetch>().mockImplementation((input, init) => new Promise((resolve, reject) => {
    requests.push({ input: input as string, signal: init!.signal!, resolve, reject })
  }))
  return { requests, fetcher }
}

describe('免费指标统一补充来源', () => {
  it('十二种免费指标不触发旧1000根预热，真实辅助来源独立于sources', async () => {
    const visible = market(rows(Date.now() - 10 * minute, 10))
    const instances: readonly IndicatorInstance[] = [
      { ...style, kind: 'footprint', parameters: { bars: 8, bins: 24 } },
      { ...style, kind: 'footprint-statistics', parameters: { bars: 8 } },
      { ...style, kind: 'swing-volume-profile', parameters: { bars: 8, bins: 24, left: 3, right: 3 } },
      { ...style, kind: 'tpo', parameters: { bars: 8, bins: 24, sessionMinutes: 30 } },
      { ...style, kind: 'large-orders', parameters: { threshold: 100_000 } },
      { ...style, kind: 'orderbook-profile', parameters: { bins: 24, rangePercent: 2 } },
      { ...style, kind: 'liquidity-heatmap', parameters: { bins: 24, rangePercent: 2 } },
      { ...style, kind: 'limit-order-heatmap', parameters: { bins: 24, rangePercent: 2 } },
      { ...style, kind: 'large-order-net-positions', parameters: { threshold: 100_000, rangePercent: 2 } },
      { ...style, kind: 'spot-net-inflow', parameters: {} },
      { ...style, kind: 'max-pain', parameters: { expiryRank: 1 } },
      { ...style, kind: 'smt-divergence', parameters: { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } },
    ]
    const client: FreeDataClient = {
      aggregateTrades: vi.fn<FreeDataClient['aggregateTrades']>().mockResolvedValue({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', trades: [], updatedAt: Date.now() }),
      depth: vi.fn<FreeDataClient['depth']>().mockResolvedValue({ product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', sampleIntervalMs: 5000, startedAt: Date.now(), snapshots: [], updatedAt: Date.now() }),
      spotCandles: vi.fn<FreeDataClient['spotCandles']>().mockResolvedValue({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', candles: [], updatedAt: Date.now() }),
      optionChain: vi.fn<FreeDataClient['optionChain']>().mockResolvedValue({ underlying: 'BTC', quoteAsset: 'USDT', expiryDate: Date.now() + day, contracts: [], observedAt: Date.now() }),
      candles: vi.fn<FreeDataClient['candles']>().mockResolvedValue(market([], { ...query, symbol: 'ETHUSDT' })),
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(market(rows(visible.candles[0]!.openTime - 66 * minute, 66))))
    vi.stubGlobal('fetch', fetcher)
    const frames: IndicatorFrame[] = []
    controller = new IndicatorDataController(query, { ...config,
      analytics: { maxTrades: 100_000, maxTradePages: 20, maxTradeWindowMs: 6 * 60 * minute, maxCells: 4000 } },
    (frame) => { frames.push(frame) }, document, client)
    controller.update(visible, instances, false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)?.history).toHaveLength(66)
    expect(frames.at(-1)?.sources).toEqual([])
    expect(frames.at(-1)?.supplemental).toMatchObject({ trades: { status: 'ready' }, depth: { status: 'ready' }, spot: { status: 'ready' }, options: { status: 'ready' }, reference: { status: 'ready', data: { symbol: 'ETHUSDT' } } })
    controller.update(visible, [instances[0]!], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)?.supplemental?.reference).toBeUndefined()
    controller.update(visible, [], false)
    expect(frames.at(-1)?.supplemental).toBeUndefined()
  })

  it('未注入analytics的旧配置仍可使用旧指标，新辅助指标明确不可用且不预热', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const { controller, last } = mount(fetcher)
    controller.update(market(rows(Date.now() - 10 * minute, 10)), [{ ...style, kind: 'spot-net-inflow', parameters: {} }], false)
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
    expect(last().supplemental?.spot?.status).toBe('unavailable')
  })
})

describe('指标预热历史', () => {
  it('合约主动买卖成交额差逐柱独立，不额外请求历史预热', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const { controller, last } = mount(fetcher)
    controller.update(market(rows(day + minute, 500)), [{ ...style, kind: 'futures-net-inflow', parameters: {} }], false)
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
    expect(last()).toMatchObject({ history: [], historyStatus: 'ready' })
  })
  it.each([{ ...style, kind: 'opening-range' as const, parameters: { minutes: 60 } },
    { ...style, kind: 'cvd-divergence' as const, parameters: { left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } }])
  ('日锚特色只补真实UTC前缀，不额外请求1000根：$kind', async (instance) => {
    const start = Date.UTC(2026, 9, 10)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(market(rows(start, 10))))
    const { controller, last } = mount(fetcher)
    controller.update(market(rows(start + 10 * minute, 5)), [instance], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(last().history).toEqual(rows(start, 10))
    expect(last().historyStatus).toBe('ready')
  })

  it.each([{ kind: 'opening-range' as const, parameters: { minutes: 60 }, interval: '2h' as const, product: 'usdm' as const },
    { kind: 'opening-range' as const, parameters: { minutes: 15 }, interval: '30m' as const, product: 'usdm' as const },
    { kind: 'cvd-divergence' as const, parameters: { left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }, interval: '1m' as const, product: 'coinm' as const },
    { kind: 'cvd-divergence' as const, parameters: { left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }, interval: '3d' as const, product: 'usdm' as const }])
  ('不为不适用日锚特色发额外请求：$kind/$product/$interval', async ({ kind, parameters, interval, product }) => {
    const identity = { product, symbol: product === 'usdm' ? 'BTCUSDT' : 'BTCUSD_PERP', interval }
    const fetcher = vi.fn<typeof fetch>()
    const { controller } = mount(fetcher, {}, identity)
    controller.update(market([bar(day + minute)], identity), [{ ...style, kind, parameters } as IndicatorInstance], false)
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('仅显示成交量无需额外预热请求', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const { controller, last } = mount(fetcher)
    controller.update(market(rows(2000 * minute, 500)), [{ ...style, kind: 'volume', parameters: {} }], true)
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
    expect(last()).toMatchObject({ history: [], historyStatus: 'ready', historyError: null })
  })

  it('分两页补足额外1000根，保留真实有序前缀且不扩大可视轴', async () => {
    const visible = market(rows(2000 * minute, 500))
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market(rows(1500 * minute, 500))))
      .mockResolvedValueOnce(json(market(rows(1000 * minute, 500))))
    const { controller, last } = mount(fetcher)
    controller.update(visible, [ma], true)
    expect(last()).toMatchObject({ market: visible, generation: 0, historyStatus: 'loading', historyError: null })
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[0]?.[0]).toBe(`api/market/candles?product=usdm&symbol=BTCUSDT&interval=1m&limit=500&endTime=${2000 * minute - 1}`)
    expect(fetcher.mock.calls[1]?.[0]).toContain(`endTime=${1500 * minute - 1}`)
    expect(fetcher.mock.calls[0]?.[1]?.credentials).toBe('same-origin')
    expect(last().history.map(candle => candle.openTime)).toEqual(rows(1000 * minute, 1000).map(candle => candle.openTime))
    expect(last().market).toBe(visible)
    expect(last().historyStatus).toBe('ready')
    expect(last().now).toBe(Date.now())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('VWAP超出普通预热数量继续补到最早展示日UTC零点', async () => {
    const start = Date.UTC(2026, 9, 9)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market(rows(start + 500 * minute, 500))))
      .mockResolvedValueOnce(json(market(rows(start, 500))))
    const { controller, last } = mount(fetcher, { warmupCandles: 10 })
    controller.update(market(rows(start + 1000 * minute, 400)), [vwap], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().history[0]?.openTime).toBe(start)
    expect(last().history).toHaveLength(1000)
  })

  it('总上限只保留紧邻窗口的连续历史，不挖掉中间或假造日锚点', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(market(rows(100 * minute, 500))))
    const { controller, last } = mount(fetcher, { maxCandles: 550 })
    controller.update(market(rows(600 * minute, 500)), [vwap], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(last().history).toHaveLength(50)
    expect(last().history[0]?.openTime).toBe(550 * minute)
    expect(last().history.at(-1)?.openTime).toBe(599 * minute)
    expect(last().historyStatus).toBe('ready')
  })

  it('空历史及零时刻可完成；不足前缀只返回实际数据', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(minute)]))).mockResolvedValueOnce(json(market([])))
    const { controller, last } = mount(fetcher)
    controller.update(market([bar(2 * minute)]), [ma], false)
    await flush()
    expect(last().history).toEqual([bar(minute)])
    expect(last().historyStatus).toBe('ready')
    controller.update(market([bar(0)]), [ma], true)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().history).toEqual([])
  })

  it.each([{ product: 'coinm' as const, symbol: 'BTCUSD_PERP', interval: '1m' as const },
    ...(['3d', '1w', '1M'] as const).map(interval => ({ ...query, interval }))])('不为不适用VWAP采集假前缀 $product/$interval', async (identity) => {
    const fetcher = vi.fn<typeof fetch>()
    const { controller, last } = mount(fetcher, {}, identity)
    controller.update(market([bar(100 * minute)], identity), [vwap], false)
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
    expect(last().historyStatus).toBe('ready')
  })
})

describe('真实周期来源共享', () => {
  it('关键水平线与前高前低枢轴共用上一完整期，不请求递推预热', async () => {
    const first = Date.UTC(2026, 9, 10)
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(first, day)], identity)))
      .mockResolvedValueOnce(json(market([bar(first - day, day)], identity)))
    const { controller, last } = mount(fetcher)
    controller.update(market([bar(first + minute)]), [keyLevels(), previous(), pivot()], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().history).toEqual([])
    expect(last().sources).toHaveLength(1)
    expect(last().sources[0]?.candles).toEqual([bar(first - day, day), bar(first, day)])
  })

  it('结构面板低同高周期均使用实际来源，同周期共享基础历史', async () => {
    const identity = { ...query, interval: '4h' as const }
    const durations: Readonly<Record<string, number>> = { '1h': 60 * minute, '4h': 240 * minute, '1d': day }
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const params = new URL(input as string, 'http://localhost/').searchParams
      const interval = params.get('interval') as CandleInterval
      const duration = durations[interval]!
      const end = Math.floor(Number(params.get('endTime')) / duration)
      return json(market(rows((end - 499) * duration, 500, duration), { ...identity, interval }))
    })
    const { controller, last } = mount(fetcher, { warmupCandles: 2 }, identity)
    controller.update(market([bar(2000 * day + 240 * minute, 240 * minute)], identity), [structure()], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(last().sources.map(item => item.interval)).toEqual(['1h', '4h', '1d'])
    expect(last().sources.every(item => item.status === 'ready')).toBe(true)
    expect(last().history).toHaveLength(500)
    expect(last().sources.find(item => item.interval === '4h')?.candles).toHaveLength(501)
  })

  it('结构同周期预热还包含左右确认窗口，不能只有基础配置数量', async () => {
    const hour = 60 * minute
    const identity = { ...query, interval: '1h' as const }
    let mainReads = 0
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const params = new URL(input as string, 'http://localhost/').searchParams
      const interval = params.get('interval') as CandleInterval
      if (interval !== '1h') return json(market([], { ...identity, interval }))
      mainReads++
      return json(market(mainReads === 1 ? rows(1997 * hour, 3, hour) : rows(1993 * hour, 4, hour), identity))
    })
    const { controller, last } = mount(fetcher, { warmupCandles: 0 }, identity)
    controller.update(market([bar(2000 * hour, hour)], identity), [structure()], false)
    await flush()
    expect(mainReads).toBe(2)
    expect(last().history).toHaveLength(7)
  })

  it('结构三来源跳窗只增加断开的源代次', async () => {
    const hour = 60 * minute
    const seen = new Set<CandleInterval>()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const interval = new URL(input as string, 'http://localhost/').searchParams.get('interval') as CandleInterval
      const advanced = seen.has(interval)
      seen.add(interval)
      return json(market([bar(interval === '1h' && advanced ? 10 * day : day,
        interval === '1h' ? hour : interval === '4h' ? 4 * hour : day)], { ...query, interval }))
    })
    const { controller, last } = mount(fetcher, { maxCandles: 1, warmupCandles: 0 })
    controller.update(market([bar(day + minute)]), [structure()], false)
    await flush()
    controller.update(market([bar(10 * day + minute)]), [structure()], false)
    await flush()
    expect(last().sources.map(item => [item.interval, item.generation])).toEqual([['1h', 1], ['4h', 0], ['1d', 0]])
    expect(last().generation).toBe(0)
  })
  it('MACD与超级趋势共用真实高周期链，并补足1000根源预热而非基础柱', async () => {
    const hour = 60 * minute
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const params = new URL(input as string, 'http://localhost/').searchParams
      const end = Math.floor(Number(params.get('endTime')) / hour)
      return json(market(rows((end - 499) * hour, 500, hour), { ...query, interval: '1h' }))
    })
    const { controller, last } = mount(fetcher)
    controller.update(market(rows(2000 * hour, 500)), [mtfMacd(), mtfTrend(), higher('1h')], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls.every(call => (call[0] as string).includes('interval=1h'))).toBe(true)
    expect(last().history).toEqual([])
    expect(last().sources).toHaveLength(1)
    expect(last().sources[0]?.candles.filter(candle => candle.closeTime < 2000 * hour).length).toBeGreaterThanOrEqual(1000)
    expect(last().sources[0]).toMatchObject({ status: 'ready', generation: 0 })
  })

  it('历史起点空页与资源上限结束源预热，按真实已取得数量发布', async () => {
    const identity = { ...query, interval: '1h' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day, 60 * minute)], identity)))
      .mockResolvedValueOnce(json(market([], identity)))
    const mounted = mount(fetcher)
    mounted.controller.update(market([bar(day + minute)]), [mtfMacd()], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(mounted.last().sources[0]).toMatchObject({ status: 'ready', candles: [bar(day, 60 * minute)] })
    mounted.controller.dispose()
    const bounded = vi.fn<typeof fetch>().mockResolvedValue(json(market(rows(100 * 60 * minute, 500, 60 * minute), identity)))
    const { controller, last } = mount(bounded, { maxCandles: 20 })
    controller.update(market([bar(599 * 60 * minute)]), [mtfTrend()], false)
    await flush()
    expect(bounded).toHaveBeenCalledTimes(1)
    expect(last().sources[0]?.candles).toHaveLength(20)
    expect(last().sources[0]?.status).toBe('ready')
  })

  it('非严格高周期MTF不请求；枢轴与前高前低复用同周期主窗口历史', async () => {
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(market([bar(day, day)], identity)))
    const { controller, last } = mount(fetcher, {}, identity)
    controller.update(market([bar(2 * day, day)], identity), [mtfMacd('1d'), mtfTrend('1h'), pivot(), previous()], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(last().history).toEqual([bar(day, day)])
    expect(last().sources[0]).toMatchObject({ interval: '1d', generation: 0 })
  })

  it('相同MTF种类换周期取消旧链，迟到响应不污染新源', async () => {
    const { fetcher, requests } = pending()
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    const visible = market([bar(day)])
    controller.update(visible, [mtfMacd('1h')], false)
    controller.update(visible, [mtfMacd('4h')], false)
    expect(requests[0]?.signal.aborted).toBe(true)
    requests[1]!.resolve(json(market([bar(day, 4 * 60 * minute)], { ...query, interval: '4h' })))
    await flush()
    requests[0]!.resolve(json(market([bar(day, 60 * minute)], { ...query, interval: '1h' })))
    await flush()
    expect(last().sources.map(item => item.interval)).toEqual(['4h'])
    expect(last().generation).toBe(0)
  })

  it('MTF源刷新页内缺口保留旧数据并报错，不跨缺口递推', async () => {
    const hour = 60 * minute
    const identity = { ...query, interval: '1h' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day, hour)], identity)))
      .mockResolvedValueOnce(json(market([bar(day, hour), bar(day + 2 * hour, hour)], identity)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(day + minute)]), [mtfMacd()], false)
    await flush()
    controller.update(market([bar(day + 2 * hour + minute)]), [mtfMacd()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'error', generation: 0, candles: [bar(day, hour)] })
    expect(last().sources[0]?.error).toContain('K线响应格式错误')
  })

  it('MTF源历史分页间缺口不合并成连续预热', async () => {
    const hour = 60 * minute
    const identity = { ...query, interval: '1h' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day + 4 * hour, hour)], identity)))
      .mockResolvedValueOnce(json(market([bar(day + hour, hour)], identity)))
    const { controller, last } = mount(fetcher)
    controller.update(market([bar(day + 4 * hour + minute)]), [mtfTrend()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'error', candles: [bar(day + 4 * hour, hour)] })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('为已有共享源新增MTF时校验保留窗口，真实补齐缺口后才就绪', async () => {
    const hour = 60 * minute
    const identity = { ...query, interval: '1h' as const }
    const retained = [bar(day, hour), bar(day + 2 * hour, hour)]
    const complete = [bar(day, hour), bar(day + hour, hour), bar(day + 2 * hour, hour)]
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market(retained, identity)))
      .mockResolvedValueOnce(json(market([bar(day + 2 * hour, hour)], identity)))
      .mockResolvedValueOnce(json(market(complete, identity)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    const visible = market([bar(day + 2 * hour + minute)])
    controller.update(visible, [higher('1h')], false)
    await flush()
    expect(last().sources[0]?.status).toBe('ready')
    controller.update(visible, [higher('1h'), mtfMacd()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'error', candles: retained })
    controller.update(market([bar(day + 2 * hour + 2 * minute)]), [higher('1h'), mtfMacd()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'ready', candles: complete, generation: 0 })
  })
  it('前高前低和高周期蜡烛共享一个实际周期，并分页至前一UTC日', async () => {
    const first = Date.UTC(2026, 9, 9)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(first, day)], { ...query, interval: '1d' })))
      .mockResolvedValueOnce(json(market([bar(first - day, day)], { ...query, interval: '1d' })))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(first + minute)]), [previous(), higher()], true)
    expect(last().sources).toEqual([{ interval: '1d', status: 'loading', candles: [], error: null, generation: 0 }])
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1]?.[0]).toContain(`endTime=${first - 1}`)
    expect(last().sources[0]).toMatchObject({ interval: '1d', status: 'ready', error: null, candles: [bar(first - day, day), bar(first, day)] })
    expect(last().generation).toBe(0)
  })

  it.each([{ interval: '1w' as const, first: Date.UTC(2026, 9, 9), current: Date.UTC(2026, 9, 5), prior: Date.UTC(2026, 8, 28) },
    { interval: '1M' as const, first: Date.UTC(2024, 2, 5), current: Date.UTC(2024, 2, 1), prior: Date.UTC(2024, 1, 1) }])('按UTC日历补齐前一$interval', async ({ interval, first, current, prior }) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(current)], { ...query, interval })))
      .mockResolvedValueOnce(json(market([bar(prior)], { ...query, interval })))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(first)]), [previous(interval)], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().sources[0]?.candles[0]?.openTime).toBe(prior)
  })

  it('相同显示周期复用主窗口与预热；更小或非严格更大配置不额外请求', async () => {
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day, day)], identity)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 }, identity)
    controller.update(market([bar(2 * day, day)], identity), [previous(), higher('1d'), higher('1h')], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(last().sources).toEqual([{ interval: '1d', status: 'ready', candles: [bar(day, day), bar(2 * day, day)], error: null, generation: 0 }])
  })

  it('普通刷新只更新最新来源，历史向左扩展才追加来源左分页', async () => {
    const source = { ...query, interval: '1h' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(2 * day, 60 * minute)], source)))
      .mockResolvedValueOnce(json(market([bar(2 * day, 60 * minute, 115)], source)))
      .mockResolvedValueOnce(json(market([bar(2 * day, 60 * minute, 116)], source)))
      .mockResolvedValueOnce(json(market([bar(day, 60 * minute)], source)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    const first = market([bar(2 * day + minute)])
    controller.update(first, [higher('1h')], false)
    await flush()
    controller.update(market([bar(2 * day + minute, minute, 115)]), [higher('1h')], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().sources[0]?.candles[0]?.close).toBe(115)
    controller.update(market([bar(day + minute), ...first.candles]), [higher('1h')], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(last().sources[0]?.candles[0]?.openTime).toBe(day)
  })
})

describe('辅助请求生命周期与代次', () => {
  it('没有窗口明确报错；尚未收到行情时可经历隐藏和恢复', () => {
    expect(() => new IndicatorDataController(query, config, vi.fn(), document.implementation.createHTMLDocument())).toThrow('缺少浏览器窗口')
    const fetcher = vi.fn<typeof fetch>()
    const { controller, frames } = mount(fetcher)
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('pageshow'))
    expect(frames).toEqual([])
    controller.update(market([]), [ma, higher()], false)
    expect(frames.at(-1)).toMatchObject({ history: [], historyStatus: 'ready', sources: [] })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('达到容量后不请求预热；相同市场与样式更新不重复读取完成的来源', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(market([bar(day, day)], { ...query, interval: '1d' })))
    const { controller, last } = mount(fetcher, { maxCandles: 1 })
    const current = market([bar(day)])
    controller.update(current, [ma, higher()], false)
    await flush()
    controller.update(current, [ma, { ...higher(), colors: ['#fff'] }], false)
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(last().history).toEqual([])
    expect(last().sources[0]?.status).toBe('ready')
  })

  it('历史HTTP失败和非Error失败可重试，严格拒绝身份错误响应', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({}, 500)).mockRejectedValueOnce('历史连接关闭')
      .mockResolvedValueOnce(json(market([], { ...query, symbol: 'ETHUSDT' }))).mockResolvedValueOnce(json(market([])))
    const { controller, last } = mount(fetcher)
    const current = market([bar(day)])
    controller.update(current, [ma], false)
    await flush()
    expect(last().historyError).toContain('500')
    controller.update(current, [ma], false)
    await flush()
    expect(last().historyError).toBe('历史连接关闭')
    controller.update(current, [ma], false)
    await flush()
    expect(last().historyStatus).toBe('error')
    controller.update(current, [ma], false)
    await flush()
    expect(last()).toMatchObject({ historyStatus: 'ready', historyError: null })
  })

  it('空来源是真实空数据，已就绪来源的空刷新作为失败保留旧值', async () => {
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([], identity)))
      .mockResolvedValueOnce(json(market([bar(day, day)], identity))).mockResolvedValueOnce(json(market([], identity)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(day)]), [higher()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'ready', candles: [] })
    controller.update(market([bar(day + minute)]), [higher()], false)
    await flush()
    controller.update(market([bar(day + 2 * minute)]), [higher()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'error', candles: [bar(day, day)] })
    expect(last().sources[0]?.error).toContain('保留上次数据')
  })

  it('来源离线跳窗丢弃断开的旧段并重新左分页，不把缺口当完整历史', async () => {
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day, day)], identity)))
      .mockResolvedValueOnce(json(market([bar(10 * day, day)], identity)))
      .mockResolvedValueOnce(json(market([bar(9 * day, day)], identity)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(day)]), [higher()], false)
    await flush()
    expect(last().sources[0]?.generation).toBe(0)
    controller.update(market([bar(9 * day + minute), bar(10 * day)]), [higher()], false)
    await flush()
    expect(last().sources[0]?.candles.map(candle => candle.openTime)).toEqual([9 * day, 10 * day])
    expect(last().sources[0]?.generation).toBe(1)
  })

  it('来源空左页可以结束；历史期间配置变化会取消分页且忽略迟到成功', async () => {
    const identity = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(2 * day, day)], identity)))
      .mockResolvedValueOnce(json(market([], identity)))
    const mounted = mount(fetcher, { warmupCandles: 0 })
    mounted.controller.update(market([bar(day), bar(2 * day)]), [higher()], false)
    await flush()
    expect(mounted.last().sources[0]).toMatchObject({ status: 'ready', candles: [bar(2 * day, day)] })
    mounted.controller.dispose()
    const { fetcher: delayed, requests } = pending()
    const { controller, frames } = mount(delayed, { warmupCandles: 0 })
    const current = market([bar(day)])
    controller.update(current, [previous()], false)
    requests[0]!.resolve(json(market([bar(day, day)], identity)))
    await flush()
    expect(requests).toHaveLength(2)
    controller.update(current, [], false)
    expect(requests[1]?.signal.aborted).toBe(true)
    const count = frames.length
    requests[1]!.resolve(json(market([bar(0, day)], identity)))
    await flush()
    expect(frames).toHaveLength(count)
  })

  it('在途来源合并主窗口的新刷新需求；重复pageshow不会多发请求', async () => {
    const { fetcher, requests } = pending()
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    const identity = { ...query, interval: '1d' as const }
    controller.update(market([bar(day)]), [higher()], false)
    controller.update(market([bar(day + minute)]), [higher()], false)
    expect(fetcher).toHaveBeenCalledTimes(1)
    requests[0]!.resolve(json(market([bar(day, day)], identity)))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    requests[1]!.resolve(json(market([bar(day, day, 115)], identity)))
    await flush()
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(last().sources[0]?.candles[0]?.close).toBe(115)
  })

  it('隐藏或删除实例取消在途请求，迟到成功和失败都不能恢复旧来源', async () => {
    const { fetcher, requests } = pending()
    const { controller, last, frames } = mount(fetcher, { warmupCandles: 0 })
    const current = market([bar(day)])
    controller.update(current, [higher()], false)
    controller.update(current, [{ ...higher(), visible: false }], false)
    expect(requests[0]?.signal.aborted).toBe(true)
    expect(last().sources).toEqual([])
    const count = frames.length
    requests[0]!.resolve(json(market([bar(day, day)], { ...query, interval: '1d' })))
    await flush()
    expect(frames).toHaveLength(count)
    controller.update(current, [higher('4h')], false)
    controller.update(current, [], false)
    requests[1]!.reject(new Error('旧失败'))
    await flush()
    expect(last().sources).toEqual([])
  })

  it('参数改变废弃旧请求，新参数独立发布且不改变计算代次', async () => {
    const { fetcher, requests } = pending()
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    const current = market([bar(day)])
    controller.update(current, [higher()], false)
    controller.update(current, [higher('4h')], false)
    expect(requests[0]?.signal.aborted).toBe(true)
    requests[1]!.resolve(json(market([bar(day)], { ...query, interval: '4h' })))
    await flush()
    expect(last().sources[0]?.interval).toBe('4h')
    expect(last().generation).toBe(0)
  })

  it('隐藏和pagehide取消，恢复可见时只按最新实例补载；dispose静默所有迟到回调', async () => {
    const { fetcher, requests } = pending()
    const { controller, last, frames } = mount(fetcher)
    controller.update(market([bar(day + minute)]), [ma, higher()], false)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(requests.every(request => request.signal.aborted)).toBe(true)
    controller.update(market([bar(day + 2 * minute)]), [higher('4h')], false)
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(2)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event('pagehide'))
    expect(requests[2]?.signal.aborted).toBe(true)
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(last().sources[0]?.interval).toBe('4h')
    controller.dispose()
    const count = frames.length
    requests[3]!.resolve(json(market([bar(day)], { ...query, interval: '4h' })))
    requests[0]!.reject(new Error('旧失败'))
    await flush()
    controller.update(market([]), [], true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames).toHaveLength(count)
  })

  it('失败保留已取得数据，失败不会缓存成ready，后续主窗口更新可以重试', async () => {
    const source = { ...query, interval: '1d' as const }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(market([bar(day, day)], source)))
      .mockRejectedValueOnce('来源断开').mockResolvedValueOnce(json({}, 404)).mockResolvedValueOnce(json(market([bar(day, day, 115)], source)))
    const { controller, last } = mount(fetcher, { warmupCandles: 0 })
    controller.update(market([bar(day)]), [higher()], false)
    await flush()
    controller.update(market([bar(day + minute)]), [higher()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'error', error: '来源断开', candles: [bar(day, day)] })
    controller.update(market([bar(day + 2 * minute)]), [higher()], false)
    await flush()
    expect(last().sources[0]?.error).toContain('404')
    controller.update(market([bar(day + 3 * minute)]), [higher()], false)
    await flush()
    expect(last().sources[0]).toMatchObject({ status: 'ready', error: null, candles: [bar(day, day, 115)] })
  })

  it('重载按市场对象去重，两次真实重载中间失败和同根更新不增加代次', async () => {
    const { fetcher, requests } = pending()
    const { controller, last, frames } = mount(fetcher)
    const first = market([bar(day)])
    controller.update(first, [ma], true)
    controller.update(first, [ma], true)
    expect(last().generation).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const second = market([bar(2 * day)])
    controller.update(second, [ma], true)
    expect(requests[0]?.signal.aborted).toBe(true)
    expect(last().generation).toBe(1)
    requests[1]!.reject(new Error('历史读取失败'))
    await flush()
    expect(last()).toMatchObject({ generation: 1, historyStatus: 'error', historyError: '历史读取失败' })
    controller.update(second, [ma], false)
    requests[2]!.resolve(json(market([])))
    await flush()
    expect(last().generation).toBe(1)
    controller.update(market([bar(3 * day)]), [ma], true)
    expect(last().generation).toBe(2)
    const count = frames.length
    requests[0]!.resolve(json(market([bar(day - minute)])))
    await flush()
    expect(frames).toHaveLength(count)
  })
})
