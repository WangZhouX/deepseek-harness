/** 原生指标查询直接消费共享服务，保留真实来源状态及分页覆盖。 */
import { describe, expect, it, vi } from 'vitest'
import type TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import type { CandleRequest, MarketAggregateTrade, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { loadIndicatorQueryFrame } from '../src/indicator-query-data.ts'
import type { IndicatorQueryDataConfig } from '../src/indicator-query-data.ts'
import type { IndicatorInstance } from '../src/indicators/types.ts'
import { createIndicatorEngine } from '../src/indicators/engine.ts'

const minute = 60_000
const hour = 60 * minute
const day = 86_400_000
const now = Date.UTC(2026, 9, 10, 12)
const style = { visible: true, colors: [], lineWidth: 1 as const }
const config: IndicatorQueryDataConfig = { inputCandles: 3, maxCandles: 10_000, warmupCandles: 1000, maxRegions: 100,
  analytics: { maxTrades: 5000, maxTradePages: 20, maxTradeWindowMs: 6 * 60 * minute, maxCells: 4000 } }
const request = { symbol: 'BTCUSDT', interval: '1m' as const, closedOnly: false }
const ma: IndicatorInstance = { ...style, kind: 'ma', parameters: { period1: 5, period2: 10, period3: 20 } }
const volume: IndicatorInstance = { ...style, kind: 'volume', parameters: {} }
const footprint: IndicatorInstance = { ...style, kind: 'footprint', parameters: { bars: 2, bins: 4 } }
function bar(openTime: number, duration = minute): MarketCandle {
  return { openTime, closeTime: openTime + duration - 1, open: 100, high: 120, low: 90, close: 110,
    volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 1100, unit: 'USDT', kind: 'quote-asset' },
    baseVolume: null, takerBuyVolume: { value: 6, unit: 'BTC', kind: 'base-asset' },
    takerBuyQuoteVolume: { value: 660, unit: 'USDT', kind: 'quote-asset' } }
}
function rows(start: number, count: number, duration = minute): MarketCandle[] {
  return Array.from({ length: count }, (_, index) => bar(start + index * duration, duration))
}
function data(candles: readonly MarketCandle[], identity: Partial<Pick<MarketCandles, 'symbol' | 'interval'>> = {}): MarketCandles {
  const symbol = identity.symbol ?? request.symbol
  return { product: 'usdm', symbol, interval: identity.interval ?? request.interval, candles, updatedAt: now,
    contract: { id: `usdm:${symbol}` as MarketCandles['contract']['id'], product: 'usdm', symbol, pair: symbol,
      baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [], ticker: null },
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: now, error: null } }
}
type Reader = Pick<TradingMarket, 'candles' | 'aggregateTrades' | 'depth' | 'spotCandles' | 'optionChain'>
function client(candles: Reader['candles'] = vi.fn<Reader['candles']>().mockResolvedValue(data(rows(now - 3 * minute, 3)))) {
  const readers = { candles: vi.fn(candles),
    aggregateTrades: vi.fn<Reader['aggregateTrades']>().mockResolvedValue({ product: 'usdm', symbol: request.symbol,
      baseAsset: 'BTC', quoteAsset: 'USDT', trades: [], updatedAt: now }),
    depth: vi.fn<Reader['depth']>().mockResolvedValue({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      snapshots: [], startedAt: now, updatedAt: now, sampleIntervalMs: 5000 }),
    spotCandles: vi.fn<Reader['spotCandles']>().mockResolvedValue({ symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      candles: [], updatedAt: now }),
    optionChain: vi.fn<Reader['optionChain']>().mockResolvedValue({ underlying: 'BTC', quoteAsset: 'USDT',
      expiryDate: now + day, contracts: [], observedAt: now }) }
  return { readers, market: readers as TradingMarket }
}
const signal = () => new AbortController().signal
const trade = (id: number, time: number): MarketAggregateTrade => ({ id: id as MarketAggregateTrade['id'], price: 110, quantity: 1, time, buyerMaker: false })

describe('原生指标查询数据装配', () => {
  it('基础输入保留全部原始字段，以来源观测时间筛掉未收盘柱', async () => {
    const candles = rows(now - 2 * minute, 3)
    const { market, readers } = client(vi.fn<Reader['candles']>().mockResolvedValue(data(candles)))
    const abort = signal()
    const frame = await loadIndicatorQueryFrame(market, { ...request, closedOnly: true }, [volume], config, abort)
    expect(frame.market.candles).toEqual(candles.slice(0, 2))
    expect(frame.market.candles[0]).toBe(candles[0])
    expect(frame.now).toBe(now)
    expect(frame.history).toEqual([])
    expect(readers.candles).toHaveBeenCalledExactlyOnceWith({ product: 'usdm', symbol: 'BTCUSDT', interval: '1m', limit: 3 }, abort)
  })

  it('基础窗口左分页后补齐1000根独立预热，且总数受maxCandles约束', async () => {
    const all = rows(now - 1503 * minute, 1503)
    const { market, readers } = client(async query => data(all
      .filter(candle => query.endTime === undefined || candle.openTime <= query.endTime).slice(-query.limit)))
    const frame = await loadIndicatorQueryFrame(market, request, [ma], config, signal())
    expect(frame.market.candles).toHaveLength(3)
    expect(frame.history).toHaveLength(1000)
    expect(readers.candles.mock.calls.map(([query]) => query.limit)).toEqual([3, 500, 500])
    const limited = await loadIndicatorQueryFrame(market, request, [ma], { ...config, maxCandles: 10 }, signal())
    expect(limited.history).toHaveLength(7)
  })

  it('VWAP和开盘区间补到UTC日锚，真实高周期共享最大递推需求', async () => {
    const all = rows(now - 1500 * minute, 1500)
    const hourly = rows(now - 1100 * 60 * minute, 1101, 60 * minute)
    const instances: IndicatorInstance[] = [{ ...style, kind: 'vwap', parameters: {} },
      { ...style, kind: 'opening-range', parameters: { minutes: 30 } },
      { ...style, kind: 'mtf-macd', parameters: { timeframe: '1h', fast: 12, slow: 26, signal: 9 } },
      { ...style, kind: 'mtf-supertrend', parameters: { timeframe: '1h', period: 10, multiplier: 3 } }]
    const { market, readers } = client(async query => data((query.interval === '1h' ? hourly : all)
      .filter(candle => query.endTime === undefined || candle.openTime <= query.endTime).slice(-query.limit), { interval: query.interval }))
    const frame = await loadIndicatorQueryFrame(market, request, instances, { ...config, warmupCandles: 10 }, signal())
    expect(frame.history[0]?.openTime).toBeLessThanOrEqual(Math.floor((now - 3 * minute) / day) * day)
    expect(frame.sources).toHaveLength(1)
    expect(frame.sources[0]?.interval).toBe('1h')
    expect(frame.sources[0]?.candles.filter(candle => candle.closeTime < now - 3 * minute).length).toBeGreaterThanOrEqual(10)
    expect(readers.candles.mock.calls.filter(([query]) => query.interval === '1h' && query.endTime === now - 1)).toHaveLength(1)
  })

  it('满1000笔同毫秒成交用fromId加一继续，多个逐笔指标共享最大bars窗口', async () => {
    const { market, readers } = client()
    const time = now - 2 * minute
    readers.aggregateTrades.mockResolvedValueOnce({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      trades: Array.from({ length: 1000 }, (_, index) => trade(index + 1, time)), updatedAt: now })
      .mockResolvedValueOnce({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT', trades: [trade(1001, time)], updatedAt: now })
    const abort = signal()
    const frame = await loadIndicatorQueryFrame(market, request, [footprint,
      { ...style, kind: 'footprint-statistics', parameters: { bars: 3 } }], config, abort)
    expect(readers.aggregateTrades.mock.calls.map(([query]) => query)).toEqual([
      { product: 'usdm', symbol: request.symbol, startTime: now - 3 * minute, endTime: now - 1 },
      { product: 'usdm', symbol: request.symbol, fromId: 1001 },
    ])
    expect(readers.aggregateTrades.mock.calls.every(([, value]) => value === abort)).toBe(true)
    expect(frame.supplemental?.trades).toMatchObject({ status: 'ready', data: { complete: true, limited: false, coveredTo: now - 1 } })
    expect(frame.supplemental?.trades?.data?.trades).toHaveLength(1001)
  })

  it('成交资源截断保留真实coveredTo，不把同毫秒尾部当作完整覆盖', async () => {
    const { market, readers } = client()
    const time = now - minute
    readers.aggregateTrades.mockResolvedValue({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      trades: Array.from({ length: 1000 }, (_, index) => trade(index + 1, time)), updatedAt: now })
    const frame = await loadIndicatorQueryFrame(market, request, [footprint], { ...config,
      analytics: { ...config.analytics, maxTrades: 5 } }, signal())
    expect(frame.supplemental?.trades?.data).toMatchObject({ complete: false, limited: true, coveredTo: time - 1 })
    expect(frame.supplemental?.trades?.data?.trades).toHaveLength(5)
    expect(createIndicatorEngine(config).calculate(frame, [footprint])[0]).toMatchObject({ status: 'warming', reason: 'trade-coverage-incomplete' })
  })

  it('成交短页恰好达到容量且已经覆盖完整窗口时保留complete', async () => {
    const { market, readers } = client()
    readers.aggregateTrades.mockResolvedValue({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      trades: [trade(1, now - 2 * minute), trade(2, now - minute)], updatedAt: now })
    const frame = await loadIndicatorQueryFrame(market, request, [footprint], { ...config,
      analytics: { ...config.analytics, maxTrades: 2 } }, signal())
    expect(frame.supplemental?.trades?.data).toMatchObject({ complete: true, limited: false, coveredTo: now - 1 })
    expect(readers.aggregateTrades).toHaveBeenCalledTimes(1)
    expect(createIndicatorEngine(config).calculate(frame, [footprint])[0]?.status).toBe('ready')
  })

  it('容量上限阻止后续小时读取时保留短页已证明的一小时覆盖', async () => {
    const from = now - 3 * hour
    const { market, readers } = client(vi.fn<Reader['candles']>().mockResolvedValue(data(rows(from, 3, hour), { interval: '1h' })))
    readers.aggregateTrades.mockResolvedValue({ product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT',
      trades: Array.from({ length: 5 }, (_, index) => trade(index + 1, from + index)), updatedAt: now })
    const frame = await loadIndicatorQueryFrame(market, { ...request, interval: '1h' }, [{ ...footprint, parameters: { bars: 3, bins: 4 } }],
      { ...config, analytics: { ...config.analytics, maxTrades: 5 } }, signal())
    expect(frame.supplemental?.trades?.data).toMatchObject({ complete: false, limited: true, coveredTo: from + hour - 1 })
    expect(readers.aggregateTrades).toHaveBeenCalledTimes(1)
  })

  it('盘口、同完整symbol现货、BTC期权和同周期peer各自独立读取', async () => {
    const { market, readers } = client(async query => query.endTime === undefined ? data(rows(now - 3 * minute, 3)) : data([], query))
    const abort = signal()
    const frame = await loadIndicatorQueryFrame(market, request, [{ ...style, kind: 'large-orders', parameters: { threshold: 100 } },
      { ...style, kind: 'orderbook-profile', parameters: { bins: 4, rangePercent: 2 } },
      { ...style, kind: 'spot-net-inflow', parameters: {} }, { ...style, kind: 'max-pain', parameters: { expiryRank: 2 } },
      { ...style, kind: 'smt-divergence', parameters: { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } }], config, abort)
    expect(readers.depth).toHaveBeenCalledExactlyOnceWith({ product: 'usdm', symbol: request.symbol }, abort)
    expect(readers.spotCandles).toHaveBeenCalledExactlyOnceWith({ symbol: request.symbol,
      interval: request.interval, limit: 3, endTime: now - 1 }, abort)
    expect(readers.optionChain).toHaveBeenCalledExactlyOnceWith({ underlying: 'BTC', expiryRank: 2 }, abort)
    expect(readers.candles.mock.calls.some(([query]) => query.symbol === 'ETHUSDT' && query.interval === '1m')).toBe(true)
    expect(frame.supplemental?.depth?.data).toBe(await readers.depth.mock.results[0]?.value)
  })

  it.each(['disabled', 'not-found', 'unsupported'])('来源%s保留unavailable，网络异常保留error', async (code) => {
    const { market, readers } = client()
    readers.spotCandles.mockRejectedValue(Object.assign(new Error('不可读取现货'), { code }))
    readers.depth.mockRejectedValue(new Error('网络断开'))
    const frame = await loadIndicatorQueryFrame(market, request, [{ ...style, kind: 'spot-net-inflow', parameters: {} },
      { ...style, kind: 'large-orders', parameters: { threshold: 100 } }], config, signal())
    expect(frame.supplemental?.spot).toMatchObject({ status: 'unavailable', data: null, error: '不可读取现货' })
    expect(frame.supplemental?.depth).toMatchObject({ status: 'error', data: null, error: '网络断开' })
  })

  it('完整别名不猜现货代码，unsupported标的不发期权请求', async () => {
    const { market, readers } = client(vi.fn<Reader['candles']>().mockResolvedValue({ ...data(rows(now - 3 * minute, 3)),
      symbol: '1000PEPEUSDT', contract: { ...data([]).contract, symbol: '1000PEPEUSDT', baseAsset: '1000PEPE' } }))
    readers.spotCandles.mockRejectedValue(Object.assign(new Error('未知现货交易对'), { code: 'not-found' }))
    const frame = await loadIndicatorQueryFrame(market, { ...request, symbol: '1000PEPEUSDT' }, [
      { ...style, kind: 'spot-net-inflow', parameters: {} }, { ...style, kind: 'max-pain', parameters: { expiryRank: 1 } }], config, signal())
    expect(readers.spotCandles.mock.calls[0]?.[0].symbol).toBe('1000PEPEUSDT')
    expect(readers.optionChain).not.toHaveBeenCalled()
    expect(frame.supplemental?.options?.status).toBe('unavailable')
  })

  it('取消后迟到结果拒绝返回frame，已取消请求不访问服务', async () => {
    let settle: (value: MarketCandles) => void = () => { throw new Error('尚未开始读取') }
    const { market, readers } = client(() => new Promise((resolve) => { settle = resolve }))
    const abort = new AbortController()
    const pending = loadIndicatorQueryFrame(market, request, [volume], config, abort.signal)
    abort.abort(new Error('本次查询已取消'))
    settle(data(rows(now - 3 * minute, 3)))
    await expect(pending).rejects.toThrow('本次查询已取消')
    await expect(loadIndicatorQueryFrame(market, request, [volume], config, abort.signal)).rejects.toThrow('本次查询已取消')
    expect(readers.candles).toHaveBeenCalledTimes(1)
  })

  it.each(['辅助来源', '高周期来源', '历史及辅助来源'] as const)('取消后等待%s中全部已启动读取结束', async (group) => {
    const abort = new AbortController()
    const quick = Promise.withResolvers<undefined>()
    const slow = Promise.withResolvers<undefined>()
    const quickStarted = Promise.withResolvers<undefined>()
    const slowStarted = Promise.withResolvers<undefined>()
    const { market, readers } = client()
    const instances: IndicatorInstance[] = []
    abort.signal.addEventListener('abort', () => { quick.reject(abort.signal.reason) }, { once: true })
    if (group === '高周期来源') {
      instances.push({ ...style, kind: 'mtf-macd', parameters: { timeframe: '1h', fast: 12, slow: 26, signal: 9 } },
        { ...style, kind: 'mtf-supertrend', parameters: { timeframe: '4h', period: 10, multiplier: 3 } })
      readers.candles.mockImplementation(async (query) => {
        if (query.interval === '1m') return data(rows(now - 3 * minute, 3))
        if (query.interval === '1h') { quickStarted.resolve(undefined); await quick.promise }
        else { slowStarted.resolve(undefined); await slow.promise }
        return data([], query)
      })
    } else {
      instances.push({ ...style, kind: 'large-orders', parameters: { threshold: 100 } })
      if (group === '辅助来源') {
        instances.push({ ...style, kind: 'spot-net-inflow', parameters: {} })
        readers.depth.mockImplementation(async () => {
          quickStarted.resolve(undefined)
          await quick.promise
          throw new Error('已取消的快速来源不应成功')
        })
        readers.spotCandles.mockImplementation(async () => {
          slowStarted.resolve(undefined)
          await slow.promise
          return { symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT', candles: [], updatedAt: now }
        })
      } else {
        instances.push(ma)
        readers.candles.mockImplementation(async (query) => {
          if (query.endTime === undefined) return data(rows(now - 3 * minute, 3))
          quickStarted.resolve(undefined)
          await quick.promise
          return data([])
        })
        readers.depth.mockImplementation(async () => {
          slowStarted.resolve(undefined)
          await slow.promise
          return { product: 'usdm', symbol: request.symbol, baseAsset: 'BTC', quoteAsset: 'USDT', snapshots: [],
            startedAt: now, updatedAt: now, sampleIntervalMs: 5000 }
        })
      }
    }
    let finished = false
    const pending = loadIndicatorQueryFrame(market, request, instances, config, abort.signal)
    const outcome = pending.then(() => { finished = true; return null }, (error: unknown) => { finished = true; return error })
    await Promise.all([quickStarted.promise, slowStarted.promise])
    abort.abort(new Error('等待读取结束后取消查询'))
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    const finishedBeforeRelease = finished
    slow.resolve(undefined)
    const error = await outcome
    expect(finishedBeforeRelease).toBe(false)
    expect(error).toBe(abort.signal.reason)
  })

  it('有限历史原样交engine判warming，旧观测时间和stale来源不能变ready', async () => {
    const limited = data([bar(now - minute)])
    const { market } = client(async query => query.endTime === undefined ? limited : data([]))
    const frame = await loadIndicatorQueryFrame(market, request, [ma], config, signal())
    expect(frame.historyStatus).toBe('ready')
    expect(createIndicatorEngine(config).calculate(frame, [ma])[0]?.status).toBe('warming')
    const old = now - day
    const stale = { ...limited, updatedAt: old, source: { ...limited.source, status: 'stale' as const, error: '上游刷新失败' } }
    const staleClient = client(async (query: CandleRequest) => ({ ...stale, interval: query.interval }))
    const staleFrame = await loadIndicatorQueryFrame(staleClient.market, request, [{ ...style, kind: 'higher-candles', parameters: { period: '1h' } }], config, signal())
    expect(staleFrame.now).toBe(old)
    expect(staleFrame.market.source.status).toBe('stale')
    expect(staleFrame.sources[0]).toMatchObject({ status: 'error', error: '上游刷新失败' })
  })

  it('基础空页不猜历史游标，也不启动需要K线窗口的辅助读取', async () => {
    const { market, readers } = client(vi.fn<Reader['candles']>().mockResolvedValue(data([])))
    const frame = await loadIndicatorQueryFrame(market, request, [ma, footprint,
      { ...style, kind: 'spot-net-inflow', parameters: {} }], config, signal())
    expect(frame.market.candles).toEqual([])
    expect(frame.history).toEqual([])
    expect(readers.candles).toHaveBeenCalledTimes(1)
    expect(readers.aggregateTrades).not.toHaveBeenCalled()
    expect(readers.spotCandles).not.toHaveBeenCalled()
  })

  it('参考合约后续分页stale保留error，不用最新页状态覆盖失败页', async () => {
    const { market, readers } = client(async (query) => {
      if (query.symbol !== 'ETHUSDT') return query.endTime === undefined ? data(rows(now - 3 * minute, 3)) : data([])
      if (query.endTime === now - 1) return data(rows(now - 3 * minute, 3), query)
      return { ...data(rows(now - 6 * minute, 3), query), source: { ...data([]).source, status: 'stale', error: '参考合约刷新失败' } }
    })
    const frame = await loadIndicatorQueryFrame(market, request, [{ ...style, kind: 'smt-divergence',
      parameters: { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 } }], config, signal())
    expect(readers.candles.mock.calls.filter(([query]) => query.symbol === 'ETHUSDT')).toHaveLength(2)
    expect(frame.supplemental?.reference).toMatchObject({ status: 'error', error: '参考合约刷新失败' })
  })

  it('真实高周期时间缺口保留error，分页没有推进也不能循环', async () => {
    const { market } = client(async (query) => {
      if (query.interval === '1m') return data(rows(now - 3 * minute, 3))
      return data([bar(now - 3 * hour, hour), bar(now - hour, hour)], query)
    })
    const frame = await loadIndicatorQueryFrame(market, request, [{ ...style, kind: 'mtf-macd',
      parameters: { timeframe: '1h', fast: 12, slow: 26, signal: 9 } }], config, signal())
    expect(frame.sources[0]).toMatchObject({ status: 'error', error: '递推来源K线存在时间缺口' })
  })

  it('高周期保留每页最早观测时刻，不把跨收盘缓存快照升级为最终柱', async () => {
    const sourceObservedAt = now - 1000
    const { market } = client(async query => query.interval === '1m' ? data(rows(now - 3 * minute, 3))
      : { ...data([bar(now - hour, hour)], query), updatedAt: sourceObservedAt })
    const frame = await loadIndicatorQueryFrame(market, { ...request, closedOnly: true }, [
      { ...style, kind: 'higher-candles', parameters: { period: '1h' } }], config, signal())
    expect(frame.now).toBe(now)
    expect(frame.sources[0]?.observedAt).toBe(sourceObservedAt)
    expect(frame.sources[0]?.candles[0]?.closeTime).toBe(now - 1)
  })
})
