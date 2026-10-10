/** 免费数据HTTP输入的单位、请求身份、顺序及取消信号。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { MarketAggregateTradeId } from '@deepseek-ai/dsh-host-market-binance'
import { decodeAggregateTrades, decodeDepthHistory, decodeOptionChain, decodeSpotCandles } from '../src/web/free-data-decode.ts'
import { FreeDataRequestError, freeDataClient } from '../src/web/free-data.ts'
import { text } from '../src/web/locale.ts'

const query = { product: 'usdm' as const, symbol: 'BTCUSDT' }
const spotQuery = { symbol: 'BTCUSDT', interval: '1m' as const, limit: 2 }
const optionQuery = { underlying: 'BTC' as const, expiryRank: 1 }
const observedAt = Date.UTC(2026, 9, 10)
const expiryDate = Date.UTC(2026, 11, 25, 8)
const book = () => ({ ...query, baseAsset: 'BTC', quoteAsset: 'USDT', sampleIntervalMs: 5000,
  startedAt: 100, updatedAt: 6000, snapshots: [{ ...query, baseAsset: 'BTC', quoteAsset: 'USDT',
    observedAt: 100, exchangeTime: 99, updateId: 0, bids: [{ price: 100, quantity: 2 }], asks: [{ price: 101, quantity: 3 }] }] })
const trades = () => ({ ...query, baseAsset: 'BTC', quoteAsset: 'USDT', updatedAt: 100,
  trades: [{ id: 0, price: 100, quantity: 2, time: 10, buyerMaker: false },
    { id: 1, price: 101, quantity: 3, time: 11, buyerMaker: true }] })
const candle = (openTime = 0) => ({ openTime, closeTime: openTime + 59_999, open: 100, high: 110, low: 90, close: 105,
  volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 1000, unit: 'USDT', kind: 'quote-asset' },
  baseVolume: null, takerBuyVolume: { value: 6, unit: 'BTC', kind: 'base-asset' },
  takerBuyQuoteVolume: { value: 600, unit: 'USDT', kind: 'quote-asset' } })
const spot = () => ({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', updatedAt: observedAt, candles: [candle()] })
const reference = (candles = [candle()]) => ({ ...query, interval: '1m', candles, updatedAt: observedAt,
  contract: { id: 'usdm:BTCUSDT', ...query, pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
    marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [], ticker: null },
  source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: observedAt, error: null } })
const options = () => ({ underlying: 'BTC', quoteAsset: 'USDT', expiryDate, observedAt, contracts: [
  { symbol: 'BTC-261225-100-C', strike: 100, side: 'CALL', expiryDate, unit: 1, openInterest: null },
  { symbol: 'BTC-261225-100-P', strike: 100, side: 'PUT', expiryDate, unit: 1, openInterest: 0 },
] })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('免费数据JSON校验', () => {
  it('保留盘口采样时刻、空交易所时间、零编号及空列表', () => {
    expect(decodeDepthHistory(book(), query)).toEqual(book())
    const value = book()
    expect(decodeDepthHistory({ ...value, snapshots: [] }, query).snapshots).toEqual([])
    expect(decodeDepthHistory({ ...value, snapshots: [{ ...value.snapshots[0], exchangeTime: null, bids: [], asks: [] }] }, query)
      .snapshots[0]?.exchangeTime).toBeNull()
  })

  it.each([
    null, [], { ...book(), product: 'coinm' }, { ...book(), symbol: 'ETHUSDT' }, { ...book(), baseAsset: '' },
    { ...book(), quoteAsset: 1 }, { ...book(), sampleIntervalMs: 0 }, { ...book(), startedAt: -1 },
    { ...book(), updatedAt: 99 }, { ...book(), snapshots: null }, { ...book(), snapshots: [null] },
    ...[
      { product: 'coinm' }, { symbol: 'ETHUSDT' }, { baseAsset: 'ETH' }, { quoteAsset: 'USD' },
      { observedAt: 6001 }, { observedAt: 99 }, { exchangeTime: -1 }, { updateId: 0.5 },
      { bids: null }, { bids: [null] }, { bids: [{ price: 0, quantity: 1 }] },
      { asks: [{ price: 101, quantity: 0 }] }, { asks: [{ price: Number.POSITIVE_INFINITY, quantity: 1 }] },
      { bids: [{ price: 100, quantity: 1 }, { price: 100, quantity: 2 }] },
      { bids: [{ price: 99, quantity: 1 }, { price: 100, quantity: 2 }] },
      { asks: [{ price: 102, quantity: 1 }, { price: 101, quantity: 2 }] },
      { bids: [{ price: 101, quantity: 1 }] },
    ].map(fields => ({ ...book(), snapshots: [{ ...book().snapshots[0], ...fields }] })),
    { ...book(), snapshots: [book().snapshots[0], book().snapshots[0]] },
    { ...book(), snapshots: [book().snapshots[0], { ...book().snapshots[0], observedAt: 200 }] },
  ])('拒绝错误盘口身份、采样顺序、编号和价档 %#', (value) => {
    expect(() => decodeDepthHistory(value, query)).toThrow()
  })

  it('聚合成交保持主动方向、编号零及合法时间区间', () => {
    expect(decodeAggregateTrades(trades(), query)).toEqual(trades())
    expect(decodeAggregateTrades(trades(), { ...query, startTime: 10, endTime: 11 })).toEqual(trades())
    expect(decodeAggregateTrades(trades(), { ...query, fromId: brandNumber<MarketAggregateTradeId>(0) })).toEqual(trades())
    expect(decodeAggregateTrades({ ...trades(), trades: [] }, query).trades).toEqual([])
  })

  it.each([
    null, { ...trades(), product: 'coinm' }, { ...trades(), symbol: 'ETHUSDT' }, { ...trades(), baseAsset: null },
    { ...trades(), updatedAt: 1.5 }, { ...trades(), trades: null }, { ...trades(), trades: [null] },
    ...[{ id: -1 }, { id: 0.5 }, { price: '100' }, { price: 0 }, { quantity: 0 }, { quantity: Number.NaN },
      { time: 1.5 }, { buyerMaker: 1 }].map(fields => ({ ...trades(), trades: [{ ...trades().trades[0], ...fields }] })),
    { ...trades(), trades: [trades().trades[1], trades().trades[0]] },
    { ...trades(), trades: [trades().trades[0], trades().trades[0]] },
    { ...trades(), trades: [trades().trades[0], { ...trades().trades[1], time: 9 }] },
  ])('拒绝无效成交字段和逆序或重复编号 %#', (value) => {
    expect(() => decodeAggregateTrades(value, query)).toThrow()
  })

  it('成交不能越过时间请求范围或回到fromId之前', () => {
    expect(() => decodeAggregateTrades(trades(), { ...query, startTime: 11 })).toThrow()
    expect(() => decodeAggregateTrades(trades(), { ...query, endTime: 10 })).toThrow()
    expect(() => decodeAggregateTrades(trades(), { ...query, fromId: brandNumber<MarketAggregateTradeId>(1) })).toThrow()
    const oversized = Array.from({ length: 1001 }, (_, id) => ({ ...trades().trades[0], id }))
    expect(() => decodeAggregateTrades({ ...trades(), trades: oversized }, query)).toThrow()
  })

  it('现货K线保留实际资产、主动买量及缺失主动量null', () => {
    expect(decodeSpotCandles(spot(), spotQuery)).toEqual(spot())
    expect(decodeSpotCandles({ ...spot(), candles: [] }, spotQuery).candles).toEqual([])
    const { takerBuyVolume: _base, takerBuyQuoteVolume: _quote, ...legacy } = candle()
    expect(decodeSpotCandles({ ...spot(), candles: [legacy] }, spotQuery).candles[0])
      .toMatchObject({ takerBuyVolume: null, takerBuyQuoteVolume: null })
  })

  it.each([
    null, { ...spot(), symbol: 'ETHUSDT' }, { ...spot(), quoteAsset: '' }, { ...spot(), candles: null },
    { ...spot(), candles: [null] }, { ...spot(), candles: [{ ...candle(), closeTime: -1 }] },
    { ...spot(), candles: [{ ...candle(), close: 200 }] }, { ...spot(), candles: [{ ...candle(), low: 0 }] },
    { ...spot(), candles: [{ ...candle(), high: 99 }] }, { ...spot(), candles: [{ ...candle(), openTime: 0.5 }] },
    { ...spot(), candles: [{ ...candle(), volume: null }] },
    ...[{ value: -1, unit: 'BTC', kind: 'base-asset' }, { value: 1, unit: 'ETH', kind: 'base-asset' },
      { value: 1, unit: 'BTC', kind: 'quote-asset' }].map(volume => ({ ...spot(), candles: [{ ...candle(), volume }] })),
    { ...spot(), candles: [{ ...candle(), takerBuyVolume: { value: 11, unit: 'BTC', kind: 'base-asset' } }] },
    { ...spot(), candles: [{ ...candle(), quoteVolume: null }] },
    { ...spot(), candles: [candle(60000), candle()] }, { ...spot(), candles: [candle(), candle()] },
  ])('拒绝现货字段、单位、OHLC或时间顺序错误 %#', (value) => {
    expect(() => decodeSpotCandles(value, spotQuery)).toThrow()
  })

  it('现货历史不越过endTime且页数不超过请求limit', () => {
    expect(() => decodeSpotCandles({ ...spot(), candles: [candle(60000)] }, { ...spotQuery, endTime: 59999 })).toThrow()
    expect(() => decodeSpotCandles({ ...spot(), candles: [candle(), candle(60000), candle(120000)] }, spotQuery)).toThrow()
    expect(decodeSpotCandles({ ...spot(), candles: [{ ...candle(), quoteVolume: null, takerBuyQuoteVolume: null,
      baseVolume: { value: 10, unit: 'BTC', kind: 'base-asset' }, takerBuyVolume: null }] }, spotQuery).candles[0]?.baseVolume?.value).toBe(10)
  })

  it('期权同一到期日保持缺失持仓null和显式零不同', () => {
    expect(decodeOptionChain(options(), optionQuery)).toEqual(options())
    const ether = { ...options(), underlying: 'ETH', contracts: options().contracts.map(entry => ({ ...entry, symbol: entry.symbol.replace('BTC', 'ETH') })) }
    expect(decodeOptionChain(ether, { ...optionQuery, underlying: 'ETH' }).underlying).toBe('ETH')
  })

  it.each([
    null, { ...options(), underlying: 'ETH' }, { ...options(), quoteAsset: 'USD' }, { ...options(), expiryDate: observedAt },
    { ...options(), expiryDate: 9e15 }, { ...options(), contracts: null }, { ...options(), contracts: [] },
    { ...options(), contracts: [null] },
    ...[{ symbol: 1 }, { symbol: 'BTC-261224-100-C' }, { symbol: 'ETH-261225-100-C' }, { symbol: 'BTC-261225-101-C' },
      { symbol: 'BTC-261225-100-P' }, { strike: 0 }, { side: 'BUY' }, { expiryDate: expiryDate + 1 }, { unit: 1000 },
      { openInterest: undefined }, { openInterest: -1 }, { openInterest: Number.POSITIVE_INFINITY }]
      .map(fields => ({ ...options(), contracts: [{ ...options().contracts[0], ...fields }] })),
    { ...options(), contracts: [options().contracts[0], options().contracts[0]] },
  ])('拒绝期权身份、到期日、行权价、单位和持仓混用 %#', (value) => {
    expect(() => decodeOptionChain(value, optionQuery)).toThrow()
  })
})

describe('免费数据HTTP客户端', () => {
  it('四个公开接口保留完整请求字段，零编号与零endTime均进入查询', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(book())).mockResolvedValueOnce(json(trades()))
      .mockResolvedValueOnce(json({ ...spot(), candles: [] })).mockResolvedValueOnce(json(options())).mockResolvedValueOnce(json(spot()))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    await freeDataClient.depth(query, signal)
    await freeDataClient.aggregateTrades({ ...query, fromId: brandNumber<MarketAggregateTradeId>(0) }, signal)
    await freeDataClient.spotCandles({ ...spotQuery, endTime: 0 }, signal)
    await freeDataClient.optionChain(optionQuery, signal)
    await freeDataClient.spotCandles(spotQuery, signal)
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      'api/market/depth?product=usdm&symbol=BTCUSDT', 'api/market/aggregate-trades?product=usdm&symbol=BTCUSDT&fromId=0',
      'api/market/spot-candles?symbol=BTCUSDT&interval=1m&limit=2&endTime=0', 'api/market/option-chain?underlying=BTC&expiryRank=1',
      'api/market/spot-candles?symbol=BTCUSDT&interval=1m&limit=2',
    ])
    for (const call of fetcher.mock.calls) expect(call[1]).toMatchObject({ credentials: 'omit', signal })
  })

  it('时间区间包含起止字段，缺省可选字段不出现在查询中', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(trades()))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    await freeDataClient.aggregateTrades({ ...query, startTime: 10, endTime: 11 }, signal)
    await freeDataClient.aggregateTrades(query, signal)
    expect(fetcher.mock.calls[0]?.[0]).toContain('&startTime=10&endTime=11')
    expect(fetcher.mock.calls[1]?.[0]).toBe('api/market/aggregate-trades?product=usdm&symbol=BTCUSDT')
  })

  it('参照合约K线复用完整身份校验和实际周期，请求历史上限不丢失', async () => {
    const candleQuery = { ...query, interval: '1m' as const, limit: 2 }
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(reference()))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    await expect(freeDataClient.candles(candleQuery, signal)).resolves.toMatchObject({ symbol: 'BTCUSDT', interval: '1m' })
    await freeDataClient.candles({ ...candleQuery, endTime: 0 }, signal)
    expect(fetcher.mock.calls[0]?.[0]).toBe('api/market/candles?product=usdm&symbol=BTCUSDT&interval=1m&limit=2')
    expect(fetcher.mock.calls[1]?.[0]).toContain('&endTime=0')
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(signal)
  })

  it('参照K线拒绝超过请求limit的响应，容量内单根及空页均保留', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(reference([candle(), candle(60000)])))
      .mockResolvedValueOnce(json(reference())).mockResolvedValueOnce(json(reference([])))
    vi.stubGlobal('fetch', fetcher)
    const request = { ...query, interval: '1m' as const, limit: 1 }
    const signal = new AbortController().signal
    await expect(freeDataClient.candles(request, signal)).rejects.toThrow(text.freeData.invalidResponse)
    await expect(freeDataClient.candles(request, signal)).resolves.toMatchObject({ candles: [candle()] })
    await expect(freeDataClient.candles(request, signal)).resolves.toMatchObject({ candles: [] })
  })

  it.each([404, 429, 503])('HTTP %i保留中文分类和状态，不解析失败正文', async (status) => {
    const response = json({ error: 'upstream secret' }, status)
    const body = vi.spyOn(response, 'json')
    const cancel = vi.spyOn(response.body!, 'cancel')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
    await expect(freeDataClient.depth(query, new AbortController().signal)).rejects.toMatchObject({ status })
    expect(body).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    expect(new FreeDataRequestError(status)).toMatchObject({ name: 'FreeDataRequestError', status })
  })

  it('空失败正文仍保留400状态', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 400 })))
    await expect(freeDataClient.depth(query, new AbortController().signal)).rejects.toMatchObject({ status: 400 })
  })

  it('丢弃失败正文遇到流异常时仍保留HTTP分类', async () => {
    const response = json({}, 503)
    vi.spyOn(response.body!, 'cancel').mockRejectedValue(new Error('stream failed'))
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
    await expect(freeDataClient.depth(query, new AbortController().signal)).rejects.toMatchObject({ status: 503 })
  })

  it('传递取消和无效正文错误', async () => {
    const aborted = new DOMException('aborted', 'AbortError')
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(aborted).mockResolvedValueOnce(new Response('{'))
    vi.stubGlobal('fetch', fetcher)
    const request = new AbortController()
    request.abort()
    await expect(freeDataClient.depth(query, request.signal)).rejects.toBe(aborted)
    await expect(freeDataClient.depth(query, new AbortController().signal)).rejects.toBeInstanceOf(SyntaxError)
  })
})
