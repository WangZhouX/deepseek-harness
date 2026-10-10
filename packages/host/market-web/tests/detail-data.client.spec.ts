// @vitest-environment jsdom
/** 真实数据控制器面对 HTTP、后台恢复和历史翻页的行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketCandle, MarketCandles, MarketContractId } from '@deepseek-ai/dsh-host-market-binance'
import { DetailDataController, decodeCandles } from '../src/web/detail-data.ts'
import type { DetailDataState } from '../src/web/detail-data.ts'

const query = { product: 'usdm' as const, symbol: 'BTCUSDT', interval: '5m' as const }
const bar = (openTime: number, close = 110): MarketCandle => ({
  openTime, closeTime: openTime + 299_999, open: 100, high: 120, low: 90, close,
  volume: { value: 10, unit: 'BTC', kind: 'base-asset' },
  quoteVolume: { value: 1100, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
  takerBuyVolume: null, takerBuyQuoteVolume: null,
})
const response = (candles: readonly MarketCandle[] = [bar(600_000), bar(900_000)]): MarketCandles => ({
  ...query, updatedAt: 1_700_000_000_000, candles,
  contract: { id: 'usdm:BTCUSDT' as MarketContractId, product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [], ticker: null },
  source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1_700_000_000_000, error: null },
})
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status })
let controller: DetailDataController | undefined

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { controller?.dispose(); controller = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function mount(fetcher: typeof fetch, maxCandles = 10_000) {
  vi.stubGlobal('fetch', fetcher)
  const states: DetailDataState[] = []
  controller = new DetailDataController(query, 5000, (state) => { states.push(state) }, document, maxCandles)
  controller.start()
  return { controller, states, last: () => states.at(-1)! }
}
async function flush() { await vi.advanceTimersByTimeAsync(0) }

describe('K线 HTTP 校验', () => {
  it('保留真实主动买量和成交额，缺失字段归一为null', () => {
    const value = response([{ ...bar(0), takerBuyVolume: { value: 3, unit: 'BTC', kind: 'base-asset' },
      takerBuyQuoteVolume: { value: 330, unit: 'USDT', kind: 'quote-asset' } }])
    expect(decodeCandles(value, query)).toEqual(value)
    const { takerBuyVolume: _base, takerBuyQuoteVolume: _quote, ...legacy } = bar(0)
    expect(decodeCandles(response([legacy]), query).candles[0]).toMatchObject({ takerBuyVolume: null, takerBuyQuoteVolume: null })
  })

  it.each([
    { takerBuyVolume: { value: 11, unit: 'BTC', kind: 'base-asset' } },
    { takerBuyVolume: { value: -1, unit: 'BTC', kind: 'base-asset' } },
    { takerBuyVolume: { value: 1, unit: 'ETH', kind: 'base-asset' } },
    { takerBuyVolume: { value: 1, unit: 'BTC', kind: 'quote-asset' } },
    { takerBuyQuoteVolume: { value: 1101, unit: 'USDT', kind: 'quote-asset' } },
    { takerBuyQuoteVolume: { value: 1, unit: 'BTC', kind: 'quote-asset' } },
    { takerBuyQuoteVolume: { value: 1, unit: 'USDT', kind: 'contracts' } },
    { takerBuyQuoteVolume: { value: 1, unit: 'USDT', kind: 'quote-asset' }, quoteVolume: null },
  ])('拒绝主动买量单位不符或超过对应总量 %j', (fields) => {
    expect(() => decodeCandles({ ...response(), candles: [{ ...bar(0), ...fields }] }, query)).toThrow()
  })

  it('校验完整合约和来源，保留 USDⓈ-M 与 COIN-M 的原始成交量单位', () => {
    expect(decodeCandles(response(), query)).toEqual(response())
    const coinQuery = { product: 'coinm' as const, symbol: 'BTCUSD_PERP', interval: '1M' as const }
    const source = response()
    const coin: MarketCandles = { ...source, ...coinQuery,
      contract: { ...source.contract, product: coinQuery.product, symbol: coinQuery.symbol,
        id: 'coinm:BTCUSD_PERP' as MarketContractId, quoteAsset: 'USD', marginAsset: 'BTC' },
      source: { ...source.source, product: 'coinm' }, candles: [{ ...bar(600_000),
        volume: { value: 5, unit: 'contract', kind: 'contracts' }, quoteVolume: null, baseVolume: { value: 0.005, unit: 'BTC', kind: 'base-asset' } }] }
    expect(decodeCandles(coin, coinQuery)).toEqual(coin)
  })

  it.each([
    null, [], { ...response(), interval: '1m' }, { ...response(), symbol: 'ETHUSDT' }, { ...response(), product: 'coinm' },
    { ...response(), contract: { ...response().contract, id: 'usdm:UNKNOWN' } },
    { ...response(), contract: { ...response().contract, symbol: 'ETHUSDT' } },
    { ...response(), contract: { ...response().contract, product: 'coinm' } },
    { ...response(), source: { ...response().source, product: 'coinm' } },
    { ...response(), updatedAt: null }, { ...response(), updatedAt: 1.5 }, { ...response(), candles: null },
    { ...response(), candles: [null] }, { ...response(), candles: [{ ...bar(0), open: '100' }] },
    { ...response(), candles: [{ ...bar(0), open: Number.POSITIVE_INFINITY }] },
    { ...response(), candles: [{ ...bar(0), openTime: -1 }] },
    { ...response(), candles: [{ ...bar(0), openTime: 0.1 }] },
    { ...response(), candles: [{ ...bar(0), closeTime: -1 }] },
    { ...response(), candles: [{ ...bar(600_000), closeTime: 599_999 }] },
    { ...response(), candles: [{ ...bar(0), low: -1 }] },
    { ...response(), candles: [{ ...bar(0), high: 99 }] },
    { ...response(), candles: [{ ...bar(0), low: 111 }] },
    { ...response(), candles: [{ ...bar(0), close: 121 }] },
    { ...response(), candles: [{ ...bar(0), close: 89 }] },
    { ...response(), candles: [bar(0), bar(0)] },
    { ...response(), candles: [bar(900_000), bar(600_000)] },
    { ...response(), candles: [{ ...bar(0), volume: null }] },
    { ...response(), candles: [{ ...bar(0), volume: { value: -1, unit: 'BTC', kind: 'base-asset' } }] },
    { ...response(), candles: [{ ...bar(0), volume: { value: 1, unit: 'ETH', kind: 'base-asset' } }] },
    { ...response(), candles: [{ ...bar(0), volume: { value: 1, unit: 'BTC', kind: 'quote-asset' } }] },
    { ...response(), candles: [{ ...bar(0), quoteVolume: { value: 1, unit: 'BTC', kind: 'quote-asset' } }] },
    { ...response(), candles: [{ ...bar(0), baseVolume: { value: 1, unit: 'USDT', kind: 'base-asset' } }] },
  ])('拒绝身份、时间、OHLC、顺序或单位不符的响应 %#', (value) => {
    expect(() => decodeCandles(value, query)).toThrow()
  })

  it('历史响应不越过请求结束时间；空历史可通过校验', () => {
    expect(() => decodeCandles(response([bar(600_000)]), { ...query, endTime: 599_999 })).toThrow()
    expect(decodeCandles(response([]), { ...query, endTime: 599_999 }).candles).toEqual([])
  })
})

describe('K线数据生命周期', () => {
  it('首屏受总上限约束，达到资源上限与真实历史到头分别报告', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response([
      bar(300_000), bar(600_000), bar(900_000), bar(1_200_000), bar(1_500_000),
    ])))
    const { controller, last } = mount(fetcher, 3)
    expect(last().historyLimited).toBe(false)
    await flush()
    expect(last().data?.candles.map(candle => candle.openTime)).toEqual([900_000, 1_200_000, 1_500_000])
    expect(last().historyLimited).toBe(true)
    expect(last().historyExhausted).toBe(false)
    await controller.loadHistory()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('历史多页只填剩余额度，满额停止读取；刷新裁左侧且重载重新判断上限', async () => {
    const page = (...indices: number[]) => response(indices.map(index => bar(index * 300_000)))
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(page(100, 101)))
      .mockResolvedValueOnce(json(page(98, 99))).mockResolvedValueOnce(json(page(95, 96, 97)))
      .mockResolvedValueOnce(json(page(101, 102))).mockResolvedValueOnce(json(page(200, 201)))
      .mockResolvedValueOnce(json(page(198, 199)))
    const { controller, last } = mount(fetcher, 5)
    await flush()
    await controller.loadHistory()
    expect(last().data?.candles).toHaveLength(4)
    expect(last().historyLimited).toBe(false)
    await controller.loadHistory()
    expect(last().data?.candles.map(candle => candle.openTime / 300_000)).toEqual([97, 98, 99, 100, 101])
    expect(last()).toMatchObject({ historyLimited: true, historyExhausted: false })
    await controller.loadHistory()
    expect(fetcher).toHaveBeenCalledTimes(3)
    await controller.retry()
    expect(last().data?.candles.map(candle => candle.openTime / 300_000)).toEqual([98, 99, 100, 101, 102])
    expect(last().historyLimited).toBe(true)
    await controller.retry()
    expect(last()).toMatchObject({ mode: 'initial', historyLimited: false, reloaded: true })
    await controller.loadHistory()
    expect(last().data?.candles.map(candle => candle.openTime / 300_000)).toEqual([198, 199, 200, 201])
  })

  it('历史在途时最新刷新占满额度，迟到历史不挤掉当前窗口', async () => {
    let release: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response([bar(600_000), bar(900_000)])))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce(json(response([bar(900_000, 115), bar(1_200_000)])))
    const { controller, last } = mount(fetcher, 3)
    await flush()
    void controller.loadHistory()
    await controller.retry()
    expect(last().historyLimited).toBe(true)
    const current = last().data?.candles
    release?.(json(response([bar(0), bar(300_000)])))
    await flush()
    expect(last().data?.candles).toEqual(current)
    expect(last().data?.candles).toHaveLength(3)
    expect(last()).toMatchObject({ historyLimited: true, historyExhausted: false, historyLoading: false })
    await controller.loadHistory()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('首次读取500根，历史向左加载且与最新刷新独立防重，按开盘时间合并', async () => {
    let historyRelease: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response()))
      .mockImplementationOnce(() => new Promise((resolve) => { historyRelease = resolve }))
      .mockResolvedValueOnce(json(response([bar(900_000, 115), bar(1_200_000)])))
    const { controller, last } = mount(fetcher)
    controller.start()
    await flush()
    expect(fetcher.mock.calls[0]?.[0]).toBe('api/market/candles?product=usdm&symbol=BTCUSDT&interval=5m&limit=500')
    void controller.loadHistory()
    void controller.loadHistory()
    expect(last().historyLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls[1]?.[0]).toContain('endTime=599999')
    expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(false)
    historyRelease?.(json(response([bar(0), bar(300_000)])))
    await flush()
    expect(last().data?.candles.map(candle => candle.openTime)).toEqual([0, 300_000, 600_000, 900_000, 1_200_000])
    expect(last().data?.candles[3]?.close).toBe(115)
    expect(last().mode).toBe('history')
    expect(last().historyLoading).toBe(false)
    expect(last().error).toBeNull()
  })

  it('空历史显示到头，失败保留现有K线并可重试', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response()))
      .mockRejectedValueOnce(new Error('网络断开。')).mockResolvedValueOnce(json(response([])))
    const { controller, last } = mount(fetcher)
    await flush()
    await controller.loadHistory()
    expect(last().historyError).toBe('网络断开。')
    expect(last().historyExhausted).toBe(false)
    expect(last().data?.candles).toHaveLength(2)
    await controller.loadHistory()
    expect(last().historyError).toBeNull()
    expect(last().historyExhausted).toBe(true)
    await controller.loadHistory()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('首次空行情、HTTP失败和重试是不同状态', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({}, 404)).mockResolvedValueOnce(json(response([])))
      .mockRejectedValueOnce('连接关闭。').mockResolvedValueOnce(json(response()))
    const { controller, last } = mount(fetcher)
    await flush()
    expect(last().data).toBeNull()
    expect(last().error).toContain('404')
    await controller.retry()
    expect(last().data?.candles).toEqual([])
    expect(last().error).toBeNull()
    await controller.retry()
    expect(last().error).toBe('连接关闭。')
    await controller.retry()
    expect(last().data?.candles).toHaveLength(2)
  })

  it('尚未开始、隐藏或没有K线时不加载历史，零时刻历史已到头', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response([bar(0)])))
    const { controller, last } = mount(fetcher)
    await controller.retry()
    await controller.loadHistory()
    expect(fetcher).not.toHaveBeenCalled()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await controller.retry()
    await flush()
    await controller.loadHistory()
    expect(last().historyExhausted).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    controller.dispose()
    controller.start()
  })

  it('500错误和空最新窗口保留成功数据，非Error历史失败允许重试', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response()))
      .mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(json(response([])))
      .mockRejectedValueOnce('历史连接关闭。')
    const { controller, last } = mount(fetcher)
    await flush()
    await controller.retry()
    expect(last().error).toContain('500')
    expect(last().data?.candles).toHaveLength(2)
    await controller.retry()
    expect(last().error).toContain('保留上次数据')
    expect(last().data?.candles).toHaveLength(2)
    await controller.loadHistory()
    expect(last().historyError).toBe('历史连接关闭。')
  })

  it('取消产生的拒绝不会报告失败，缺少浏览器窗口会明确失败', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response()))
      .mockImplementation((_input, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => { reject(new DOMException('已暂停。', 'AbortError')) }, { once: true })
      }))
    const { controller, last } = mount(fetcher)
    await flush()
    void controller.loadHistory()
    void controller.retry()
    window.dispatchEvent(new Event('pagehide'))
    await flush()
    expect(last().historyError).toBeNull()
    expect(last().error).toBeNull()
    const detached = new DetailDataController(query, 5000, vi.fn(), document.implementation.createHTMLDocument(), 10_000)
    expect(() =>{  detached.start() }).toThrow('缺少浏览器窗口')
    detached.dispose()
  })

  it('隐藏和pagehide取消所有在途请求，恢复事件只触发一次并忽略旧响应', async () => {
    const pending: { signal: AbortSignal; release: (value: Response) => void }[] = []
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response())).mockImplementation((_input, init) =>
      new Promise((resolve) => { pending.push({ signal: init!.signal!, release: resolve }) }))
    const { controller, last, states } = mount(fetcher)
    await flush()
    void controller.loadHistory()
    await vi.advanceTimersByTimeAsync(5000)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pending.every(request => request.signal.aborted)).toBe(true)
    expect(last().loading).toBe(false)
    const count = states.length
    pending[0]!.release(json(response([bar(0)])))
    pending[1]!.release(json(response([bar(900_000, 119)])))
    await flush()
    expect(states).toHaveLength(count)
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(3)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(4)
    window.dispatchEvent(new Event('pagehide'))
    expect(pending[2]!.signal.aborted).toBe(true)
    pending[2]!.release(json(response()))
    await flush()
    controller.dispose()
    controller.dispose()
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('卸载旧周期后迟到的请求不发布，新周期独立读取', async () => {
    let release: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce(json({ ...response(), interval: '1m' }))
    const { controller: previous, states } = mount(fetcher)
    previous.dispose()
    const count = states.length
    const next = new DetailDataController({ ...query, interval: '1m' }, 5000, (state) => { states.push(state) }, document, 10_000)
    controller = next
    next.start()
    release?.(json(response()))
    await flush()
    expect(states.slice(count).filter(state => state.data !== null)).toHaveLength(1)
    expect(states.at(-1)?.data?.interval).toBe('1m')
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(fetcher.mock.calls[1]?.[0]).toContain('interval=1m')
  })

  it('长时间恢复时最新窗口无法接续，明确重新载入并忽略旧窗口历史', async () => {
    let releaseHistory: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response()))
      .mockImplementationOnce(() => new Promise((resolve) => { releaseHistory = resolve }))
      .mockResolvedValueOnce(json(response([bar(10_000_000), bar(10_300_000)])))
    const { controller, last } = mount(fetcher)
    await flush()
    void controller.loadHistory()
    await controller.retry()
    expect(last().mode).toBe('initial')
    expect(last().reloaded).toBe(true)
    expect(last().historyLoading).toBe(false)
    expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(last().data?.candles.map(candle => candle.openTime)).toEqual([10_000_000, 10_300_000])
    releaseHistory?.(json(response([bar(0)])))
    await flush()
    expect(last().data?.candles).toHaveLength(2)
  })

  it('自动刷新只保留500根，用户主动加载的历史扩大保留窗口', async () => {
    const candles = Array.from({ length: 500 }, (_value, index) => bar((index + 1) * 300_000))
    const newer = [...candles.slice(1), bar(501 * 300_000)]
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response(candles)))
      .mockResolvedValueOnce(json(response(newer)))
      .mockResolvedValueOnce(json(response([bar(0), bar(300_000)])))
      .mockResolvedValueOnce(json(response([...newer.slice(1), bar(502 * 300_000)])))
    const { controller, last } = mount(fetcher)
    await flush()
    await controller.retry()
    expect(last().data?.candles).toHaveLength(500)
    expect(last().data?.candles[0]?.openTime).toBe(600_000)
    await controller.loadHistory()
    expect(last().data?.candles).toHaveLength(502)
    await controller.retry()
    expect(last().data?.candles).toHaveLength(502)
    expect(last().data?.candles[0]?.openTime).toBe(300_000)
  })

  it('满窗口刷新裁掉首根后，正在返回的历史仍加载并保留连接两段的K线', async () => {
    const candles = Array.from({ length: 500 }, (_value, index) => bar((index + 2) * 300_000))
    let release: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response(candles)))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce(json(response([...candles.slice(1), bar(502 * 300_000)])))
    const { controller, last } = mount(fetcher)
    await flush()
    void controller.loadHistory()
    await controller.retry()
    release?.(json(response([bar(300_000)])))
    await flush()
    expect(last().mode).toBe('history')
    expect(last().data?.candles).toHaveLength(502)
    expect(last().data?.candles.slice(0, 3).map(candle => candle.openTime)).toEqual([300_000, 600_000, 900_000])
    expect(last().data?.candles.at(-1)?.openTime).toBe(502 * 300_000)
    expect(last().historyLoading).toBe(false)
    expect(last().historyError).toBeNull()
  })

  it('历史请求期间窗口完全移走时明确提示重试，避免拼接有缺口的两段数据', async () => {
    const page = (first: number) => Array.from({ length: 500 }, (_value, index) => bar((index + first) * 300_000))
    let release: ((value: Response) => void) | undefined
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response(page(1))))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce(json(response(page(500)))).mockResolvedValueOnce(json(response(page(999))))
    const { controller, last } = mount(fetcher)
    await flush()
    void controller.loadHistory()
    await controller.retry()
    await controller.retry()
    release?.(json(response([bar(0)])))
    await flush()
    expect(last().data?.candles).toHaveLength(500)
    expect(last().data?.candles[0]?.openTime).toBe(999 * 300_000)
    expect(last().historyLoading).toBe(false)
    expect(last().historyError).toContain('请重新加载更早K线')
  })

  it('历史起点被最新窗口裁掉后恢复历史加载，重新加载可找回起点', async () => {
    const candles = Array.from({ length: 500 }, (_value, index) => bar(index * 300_000))
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(response(candles)))
      .mockResolvedValueOnce(json(response(candles)))
      .mockResolvedValueOnce(json(response([...candles.slice(1), bar(500 * 300_000)])))
      .mockResolvedValueOnce(json(response([bar(0)])))
    const { controller, last } = mount(fetcher)
    await flush()
    await controller.loadHistory()
    expect(last().historyExhausted).toBe(true)
    await controller.retry()
    expect(last().historyExhausted).toBe(true)
    await controller.retry()
    expect(last().historyExhausted).toBe(false)
    await controller.loadHistory()
    expect(last().data?.candles[0]?.openTime).toBe(0)
    expect(fetcher.mock.calls[3]?.[0]).toContain('endTime=299999')
  })
})
