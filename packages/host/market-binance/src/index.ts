/** 公开币安合约行情的 Cordis 服务。 */
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { addAbortListener } from 'node:events'
import { AnalyticsReader } from './analytics-reader.ts'
import { ExecutionReader } from './execution.ts'
import type { AnalyticsOrigin } from './analytics-reader.ts'
import { CandleDataError, parseCandles } from './candles.ts'
import { parseMarket } from './parse.ts'
import type { CandleRequest, MarketCandles, MarketContract, MarketProduct, MarketSnapshot, MarketSource } from './types.ts'
import type { ExecutionQuote, ExecutionQuoteRequest } from './execution-types.ts'
import type {
  AggregateTradeRequest, MarketAggregateTrades, MarketDepthHistory, MarketDepthRequest,
  MarketOptionChain, MarketSpotCandles, OptionChainRequest, SpotCandleRequest,
} from './analytics-types.ts'

export type { MarketAmount, MarketContract, MarketContractId, MarketProduct, MarketSnapshot, MarketSource, MarketTicker } from './types.ts'
export type { CandleInterval, CandleRequest, MarketCandle, MarketCandles } from './types.ts'
export type { ExecutionQuote, ExecutionQuoteLevel, ExecutionQuoteRequest, ExecutionQuoteRules } from './execution-types.ts'
export type {
  AggregateTradeRequest, MarketAggregateTrade, MarketAggregateTradeId, MarketAggregateTrades,
  MarketDepthHistory, MarketDepthLevel, MarketDepthRequest, MarketDepthSnapshot, MarketDepthUpdateId,
  MarketOptionChain, MarketOptionContract, MarketOptionSymbol, MarketSpotCandles, OptionChainRequest, SpotCandleRequest,
} from './analytics-types.ts'
export { CandleDataError } from './candles.ts'
export { DepthDataError } from './depth.ts'
export { AggregateTradesDataError } from './trades.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { tradingMarket: TradingMarket }
}

/** 由部署补丁显式指定的公开行情地址、产品和刷新时限。 */
export interface Config {
  /** USDⓈ-M HTTP(S) 根地址，不含凭证、查询或片段。 */
  usdmBaseUrl: string
  /** COIN-M HTTP(S) 根地址，不含凭证、查询或片段。 */
  coinmBaseUrl: string
  /** 现货HTTP(S)根地址，不含凭证、路径、查询或片段。 */
  spotBaseUrl: string
  /** 期权HTTP(S)根地址，不含凭证、路径、查询或片段。 */
  optionsBaseUrl: string
  /** 启用的产品；空数组禁用全部网络读取。 */
  markets: MarketProduct[]
  /** 每个 GET 请求的完整响应时限。 */
  timeoutMs: number
  /** 共享后台刷新周期。 */
  refreshIntervalMs: number
  /** 成功或失败刷新后，消费者复用结果的最长时间。 */
  cacheTtlMs: number
  /** 已完成的成功 K 线查询可复用的最长时间；零表示每次重新读取。 */
  candleCacheTtlMs: number
  /** 成功 K 线查询缓存的最大条目数。 */
  candleCacheMaxEntries: number
  /** 成功公开成交、现货和期权查询的缓存时限；零表示不复用。 */
  analyticsCacheTtlMs: number
  /** 公开成交、现货和期权查询共享缓存的最大条目数。 */
  analyticsCacheMaxEntries: number
  /** 同一完整合约盘口成功拉取的最短间隔。 */
  bookSampleIntervalMs: number
  /** 每个合约最多保留的不同更新编号盘口快照数。 */
  bookSampleMaxEntries: number
  /** 最多保留盘口采样历史的完整合约数。 */
  bookMarketMaxEntries: number
}

const positiveInteger = () => z.number().step(1).min(1).max(2_147_483_647)

/** 配置在插件激活前校验，部署值没有隐式默认。 */
export const Config: z<Config> = z.object({
  usdmBaseUrl: z.string().pattern(/^https?:\/\//).required(),
  coinmBaseUrl: z.string().pattern(/^https?:\/\//).required(),
  spotBaseUrl: z.string().pattern(/^https?:\/\//).required(),
  optionsBaseUrl: z.string().pattern(/^https?:\/\//).required(),
  markets: z.array(z.union(['usdm', 'coinm'])).required(),
  timeoutMs: positiveInteger().required(),
  refreshIntervalMs: positiveInteger().required(),
  cacheTtlMs: z.number().step(1).min(0).max(2_147_483_647).required(),
  candleCacheTtlMs: z.number().step(1).min(0).max(2_147_483_647).required(),
  candleCacheMaxEntries: positiveInteger().required(),
  analyticsCacheTtlMs: z.number().step(1).min(0).max(2_147_483_647).required(),
  analyticsCacheMaxEntries: positiveInteger().required(),
  bookSampleIntervalMs: positiveInteger().required(),
  bookSampleMaxEntries: positiveInteger().required(),
  bookMarketMaxEntries: positiveInteger().required(),
})

const products: readonly MarketProduct[] = ['usdm', 'coinm']
const names: Record<MarketProduct, string> = { usdm: '币安 USDⓈ-M 合约', coinm: '币安 COIN-M 合约' }
const originNames: Record<AnalyticsOrigin, string> = { ...names, spot: '币安现货', options: '币安期权' }
const prefixes: Record<MarketProduct, string> = { usdm: '/fapi/v1/', coinm: '/dapi/v1/' }

interface SourceState {
  source: MarketSource
  contracts: MarketContract[]
}

function baseUrl(value: string, product: AnalyticsOrigin): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch (cause) {
    throw new Error(`${originNames[product]} 根地址必须是有效的 HTTP(S) URL`, { cause })
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`${originNames[product]} 根地址只允许 HTTP(S) 主机，不得含凭证、路径、查询或片段`)
  }
  return url
}

/** 仅公开 GET 行情，所有消费者共享刷新和内存快照。 */
export default class TradingMarket extends Service {
  static Config = Config
  private readonly lifetime = new AbortController()
  private readonly settings: Config
  private readonly urls: Record<AnalyticsOrigin, URL>
  private readonly analytics: AnalyticsReader
  private readonly execution: ExecutionReader
  private readonly states: Record<MarketProduct, SourceState>
  private pending: Promise<void> | undefined
  private lastAttemptAt: number | null = null
  private readonly candleRequests = new Set<Promise<MarketCandles>>()
  private readonly executionRequests = new Set<Promise<ExecutionQuote>>()
  private readonly candleCache = new Map<string, MarketCandles>()

  constructor(ctx: Context, config: Config) {
    const urls = {
      usdm: baseUrl(config.usdmBaseUrl, 'usdm'), coinm: baseUrl(config.coinmBaseUrl, 'coinm'),
      spot: baseUrl(config.spotBaseUrl, 'spot'), options: baseUrl(config.optionsBaseUrl, 'options'),
    }
    if (new Set(config.markets).size !== config.markets.length) throw new Error('行情 markets 不得重复指定产品')
    super(ctx, 'tradingMarket')
    this.settings = config
    this.urls = urls
    this.analytics = new AnalyticsReader(config, this.lifetime.signal,
      (origin, path, query, signal) => this.readJson(origin, path, query, signal),
      (product, symbol, signal) => this.getContract({ product, symbol }, signal))
    this.execution = new ExecutionReader((path, query, signal) => this.readJson('usdm', path, query, signal))
    const state = (product: MarketProduct): SourceState => ({
      source: {
        product, name: names[product], status: config.markets.includes(product) ? 'loading' : 'disabled',
        lastSuccessfulAt: null, error: null,
      },
      contracts: [],
    })
    this.states = { usdm: state('usdm'), coinm: state('coinm') }
    ctx.effect(() => {
      const timer = setInterval(() => { void this.refresh() }, config.refreshIntervalMs)
      timer.unref()
      return async () => {
        clearInterval(timer)
        this.lifetime.abort(new Error('行情服务已卸载'))
        this.candleCache.clear()
        await Promise.allSettled([...this.candleRequests, ...this.executionRequests, this.pending, this.analytics.close()])
      }
    })
  }

  /**
   * 读取缓存或等待一次共享刷新；来源失败以 sources 状态返回。
   * @returns 包含每个来源状态的行情快照；卸载后拒绝读取。
   */
  async snapshot(): Promise<MarketSnapshot> {
    this.lifetime.signal.throwIfAborted()
    if (this.pending) await this.pending
    else if (this.lastAttemptAt === null || Date.now() - this.lastAttemptAt >= this.settings.cacheTtlMs) await this.refresh()
    this.lifetime.signal.throwIfAborted()
    const sources = products.map(product => this.states[product].source)
    const successful = sources.flatMap(source => source.lastSuccessfulAt === null ? [] : [source.lastSuccessfulAt])
    return {
      contracts: products.flatMap(product => this.states[product].contracts),
      sources, updatedAt: successful.length === 0 ? null : Math.max(...successful),
    }
  }

  /**
   * 读取完整合约的一页 K 线；只缓存已完成的成功查询，取消彼此独立。
   * @param request - 已由消费者验证的产品、完整代码、周期及分页参数。
   * @param signal - 本次消费者的取消信号，同时传递给 K 线 HTTP 请求。
   * @returns 保留原生成交单位的 K 线；禁用、未知合约或来源不可用时抛出 CandleDataError。
   */
  async candles(request: CandleRequest, signal: AbortSignal): Promise<MarketCandles> {
    this.lifetime.signal.throwIfAborted()
    signal.throwIfAborted()
    const pending = this.readCandles(request, signal)
    this.candleRequests.add(pending)
    try {
      return await pending
    } finally {
      this.candleRequests.delete(pending)
    }
  }

  /**
   * 独立采集美元本位执行报价，不缓存盘口或猜测交易精度。
   * @param request - 完整美元本位合约代码。
   * @param signal - 本消费者的独立取消信号。
   * @returns 保留十进制原文的标记价格、盘口和交易规则。
   */
  async executionQuote(request: ExecutionQuoteRequest, signal: AbortSignal): Promise<ExecutionQuote> {
    this.lifetime.signal.throwIfAborted()
    signal.throwIfAborted()
    if (!this.settings.markets.includes('usdm')) throw new CandleDataError('disabled', '美元本位执行报价未启用')
    const pending = this.execution.read(request, AbortSignal.any([this.lifetime.signal, signal]))
    this.executionRequests.add(pending)
    try {
      return await pending
    } catch (error) {
      this.lifetime.signal.throwIfAborted()
      signal.throwIfAborted()
      if (error instanceof CandleDataError) throw error
      throw new CandleDataError('unavailable', `执行报价请求失败：${String(error)}`)
    } finally {
      this.executionRequests.delete(pending)
    }
  }

  /**
   * 读取公开盘口及按需采样历史；不同消费者共享已完成样本。
   * @param request - 完整美元本位合约身份。
   * @param signal - 本消费者的独立取消信号。
   * @returns 有界内存盘口历史，进程重启后重新开始采集。
   */
  depth(request: MarketDepthRequest, signal: AbortSignal): Promise<MarketDepthHistory> {
    return this.analytics.depth(request, signal)
  }

  /**
   * 读取一页最多1000笔美元本位聚合成交，不包含账户身份。
   * @param request - 最新页、完整时间区间或独立fromId分页。
   * @param signal - 本消费者的独立取消信号。
   * @returns 保留实际主动成交方向和基础资产数量的成交页。
   */
  aggregateTrades(request: AggregateTradeRequest, signal: AbortSignal): Promise<MarketAggregateTrades> {
    return this.analytics.aggregateTrades(request, signal)
  }

  /**
   * 读取经现货交易对列表确认的同代码K线。
   * @param request - 完整现货代码、周期和页容量。
   * @param signal - 本消费者的独立取消信号。
   * @returns 现货K线及已经确认的资产单位。
   */
  spotCandles(request: SpotCandleRequest, signal: AbortSignal): Promise<MarketSpotCandles> {
    return this.analytics.spotCandles(request, signal)
  }

  /**
   * 读取币安BTC或ETH单一期权到期日的公开持仓。
   * @param request - 标的及从1开始的未来到期顺序。
   * @param signal - 本消费者的独立取消信号。
   * @returns 单一期权链，未公布的持仓保留null。
   */
  optionChain(request: OptionChainRequest, signal: AbortSignal): Promise<MarketOptionChain> {
    return this.analytics.optionChain(request, signal)
  }

  private async getContract(request: Pick<CandleRequest, 'product' | 'symbol'>, signal: AbortSignal): Promise<MarketContract> {
    if (!this.settings.markets.includes(request.product)) throw new CandleDataError('disabled', '该合约产品未启用')
    const snapshot = await new Promise<MarketSnapshot>((resolve, reject) => {
      const listener = addAbortListener(signal, () => {
        const reason: unknown = signal.reason
        reject(reason instanceof Error ? reason : new Error('K 线消费者已取消', { cause: reason }))
      })
      void this.snapshot().then(resolve, reject).finally(() => { listener[Symbol.dispose]() })
    })
    signal.throwIfAborted()
    const source = this.states[request.product].source
    const contract = snapshot.contracts.find(entry => entry.product === request.product && entry.symbol === request.symbol)
    if (!contract) {
      if (source.status === 'error') throw new CandleDataError('unavailable', `${source.name} 合约列表暂时不可用：${source.error}`)
      throw new CandleDataError('not-found', `没有找到可交易合约 ${request.product}:${request.symbol}`)
    }
    return contract
  }

  private async readCandles(request: CandleRequest, signal: AbortSignal): Promise<MarketCandles> {
    const contract = await this.getContract(request, signal)
    const source = this.states[request.product].source
    const key = JSON.stringify([request.product, request.symbol, request.interval, request.limit, request.endTime])
    const cached = this.candleCache.get(key)
    if (cached && Date.now() - cached.updatedAt < this.settings.candleCacheTtlMs) return { ...cached, contract, source }
    this.candleCache.delete(key)
    const query = new URLSearchParams({ symbol: request.symbol, interval: request.interval, limit: String(request.limit) })
    if (request.endTime !== undefined) query.set('endTime', String(request.endTime))
    try {
      const response = await this.fetchJson(request.product, 'klines', query, signal)
      this.lifetime.signal.throwIfAborted()
      signal.throwIfAborted()
      const result: MarketCandles = {
        product: request.product, symbol: request.symbol, interval: request.interval, contract, source,
        candles: parseCandles(contract, response), updatedAt: Date.now(),
      }
      this.candleCache.set(key, result)
      if (this.candleCache.size > this.settings.candleCacheMaxEntries) {
        // 缓存超过显式正数容量时，首个键必定存在。
        this.candleCache.delete(this.candleCache.keys().next().value as string)
      }
      return result
    } catch (error) {
      this.lifetime.signal.throwIfAborted()
      signal.throwIfAborted()
      if (error instanceof CandleDataError) throw error
      throw new CandleDataError('unavailable', `K 线请求失败：${String(error)}`)
    }
  }

  private refresh(): Promise<void> {
    if (this.pending) return this.pending
    this.pending = Promise.all(this.settings.markets.map(product => this.refreshSource(product))).then(() => {}).finally(() => {
      this.lastAttemptAt = Date.now()
      this.pending = undefined
    })
    return this.pending
  }

  private async refreshSource(product: MarketProduct): Promise<void> {
    const state = this.states[product]
    state.source = { ...state.source, status: state.source.lastSuccessfulAt === null ? 'loading' : 'stale' }
    try {
      // 两个响应都完成后才发布一个产品，失败请求的同伴也由本次刷新收尾。
      const results = await Promise.allSettled([
        this.fetchJson(product, 'exchangeInfo'), this.fetchJson(product, 'ticker/24hr'),
      ])
      const exchange = results[0]
      const ticker = results[1]
      if (exchange.status === 'rejected') throw exchange.reason
      if (ticker.status === 'rejected') throw ticker.reason
      const contracts = parseMarket(product, exchange.value, ticker.value)
      if (this.lifetime.signal.aborted) return
      state.contracts = contracts
      state.source = { ...state.source, status: 'ready', lastSuccessfulAt: Date.now(), error: null }
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      state.source = {
        ...state.source, status: state.source.lastSuccessfulAt === null ? 'error' : 'stale',
        error: `${names[product]}：${String(error)}`,
      }
    }
  }

  private fetchJson(
    product: MarketProduct, endpoint: string, query?: URLSearchParams, consumerSignal?: AbortSignal,
  ): Promise<unknown> {
    return this.readJson(product, `${prefixes[product]}${endpoint}`, query, consumerSignal)
  }

  private async readJson(
    product: AnalyticsOrigin, path: string, query?: URLSearchParams, consumerSignal?: AbortSignal,
  ): Promise<unknown> {
    const timeout = new AbortController()
    const timer = setTimeout(() => { timeout.abort(new Error(`行情请求超时（${this.settings.timeoutMs} 毫秒）`)) }, this.settings.timeoutMs)
    const signal = AbortSignal.any(consumerSignal === undefined
      ? [this.lifetime.signal, timeout.signal]
      : [this.lifetime.signal, timeout.signal, consumerSignal])
    try {
      const url = new URL(path, this.urls[product])
      if (query !== undefined) url.search = query.toString()
      const response = await fetch(url, { method: 'GET', credentials: 'omit', signal })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`行情请求 ${path} 返回 HTTP ${response.status}`)
      }
      try {
        return await response.json()
      } catch (cause) {
        signal.throwIfAborted()
        throw new Error(`行情响应 ${path} 不是有效 JSON`, { cause })
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
