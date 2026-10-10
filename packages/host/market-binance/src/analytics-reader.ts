/** 免费公开成交、盘口、现货和期权的有界读取与采样。 */
import { addAbortListener } from 'node:events'
import { CandleDataError } from './candles.ts'
import { DepthDataError, parseDepth } from './depth.ts'
import { AggregateTradesDataError, parseAggregateTrades } from './trades.ts'
import { parseSpotCandles } from './spot.ts'
import { parseOptionChain, selectOptionExpiry } from './options.ts'
import type { Config } from './index.ts'
import type { MarketContract, MarketProduct } from './types.ts'
import type {
  AggregateTradeRequest, MarketAggregateTrades, MarketDepthHistory, MarketDepthRequest,
  MarketOptionChain, MarketSpotCandles, OptionChainRequest, SpotCandleRequest,
} from './analytics-types.ts'

/** 公开HTTP来源；现货和期权不复用合约主机。 */
export type AnalyticsOrigin = MarketProduct | 'spot' | 'options'

/** 由服务提供的完整正文超时及生命周期取消。 */
export type AnalyticsJsonReader = (origin: AnalyticsOrigin, path: string, query: URLSearchParams, signal: AbortSignal) => Promise<unknown>

/** 共享合约列表确认；不得按基础资产猜测完整代码。 */
export type AnalyticsContractReader = (product: MarketProduct, symbol: string, signal: AbortSignal) => Promise<MarketContract>

interface ResultMap {
  trades: MarketAggregateTrades
  spot: MarketSpotCandles
  options: MarketOptionChain
}

interface CacheEntry {
  value: ResultMap[keyof ResultMap]
  updatedAt: number
}

interface BookState {
  history: MarketDepthHistory
  lastReadAt: number
}

const hourMs = 3_600_000
const tradeHistoryMs = 48 * hourMs
const validTime = (value: number) => Number.isSafeInteger(value) && value >= 0

/** 只在消费者读取时采集，重启清空全部盘口历史；不会补造离线样本。 */
export class AnalyticsReader {
  private readonly requests = new Set<Promise<unknown>>()
  private readonly cache = new Map<string, CacheEntry>()
  private readonly books = new Map<string, BookState>()
  private readonly bookQueues = new Map<string, Promise<void>>()

  /**
   * 创建一个与行情插件同生命周期的有界读取器。
   * @param settings - 已验证且没有隐式默认的部署容量和时限。
   * @param lifetime - 插件卸载信号。
   * @param readJson - 公开GET及完整正文时限。
   * @param getContract - 确认完整合约及启用状态。
   */
  constructor(
    private readonly settings: Config,
    private readonly lifetime: AbortSignal,
    private readonly readJson: AnalyticsJsonReader,
    private readonly getContract: AnalyticsContractReader,
  ) {}

  /**
   * 读取美元本位盘口和本进程已采集历史，同更新编号不会新增样本。
   * @param request - 完整合约身份。
   * @param signal - 仅取消本消费者。
   * @returns 有界采样历史，startedAt保留首次采集时间。
   */
  depth(request: MarketDepthRequest, signal: AbortSignal): Promise<MarketDepthHistory> {
    return this.run(signal, async () => {
      if (request.product !== 'usdm') throw new DepthDataError('unsupported', '盘口采样目前仅支持 USDⓈ-M 合约')
      const contract = await this.getContract(request.product, request.symbol, signal)
      this.check(signal)
      const key = JSON.stringify([request.product, request.symbol])
      return this.queueBook(key, signal, () => this.sampleBook(key, contract, signal))
    })
  }

  /**
   * 读取一页最多1000笔聚合成交；时间范围最多回溯48小时且跨度小于1小时。
   * @param request - 无范围最新页、完整时间区间或独立fromId分页。
   * @param signal - 仅取消本消费者。
   * @returns 按编号升序去重的真实聚合成交。
   */
  aggregateTrades(request: AggregateTradeRequest, signal: AbortSignal): Promise<MarketAggregateTrades> {
    return this.run(signal, async () => {
      if (request.product !== 'usdm') throw new AggregateTradesDataError('unsupported', '聚合成交目前仅支持 USDⓈ-M 合约')
      this.validateTrades(request)
      const contract = await this.getContract(request.product, request.symbol, signal)
      const query = new URLSearchParams({ symbol: request.symbol, limit: '1000' })
      if (request.startTime !== undefined) query.set('startTime', String(request.startTime))
      if (request.endTime !== undefined) query.set('endTime', String(request.endTime))
      if (request.fromId !== undefined) query.set('fromId', String(request.fromId))
      return this.cached('trades', JSON.stringify(request), signal, async () => {
        const raw = await this.readJson('usdm', '/fapi/v1/aggTrades', query, signal)
        this.check(signal)
        return parseAggregateTrades(contract, raw, Date.now())
      })
    })
  }

  /**
   * 在现货exchangeInfo确认完整交易对后读取同一代码K线。
   * @param request - 完整现货代码、周期、页容量及历史结束时间。
   * @param signal - 仅取消本消费者。
   * @returns 保留现货基础资产和计价单位的K线。
   */
  spotCandles(request: SpotCandleRequest, signal: AbortSignal): Promise<MarketSpotCandles> {
    return this.run(signal, async () => {
      if (this.settings.markets.length === 0) throw new CandleDataError('disabled', '公开行情读取未启用')
      if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 1000
        || (request.endTime !== undefined && !validTime(request.endTime))) {
        throw new CandleDataError('unavailable', '现货 K 线分页参数超出公开接口范围')
      }
      return this.cached('spot', JSON.stringify(request), signal, async () => {
        const exchangeInfo = await this.readJson('spot', '/api/v3/exchangeInfo', new URLSearchParams({ symbol: request.symbol }), signal)
        this.check(signal)
        // 先确认交易对，未知代码不会继续请求K线或猜测资产单位。
        parseSpotCandles(request.symbol, exchangeInfo, [], Date.now())
        const query = new URLSearchParams({ symbol: request.symbol, interval: request.interval, limit: String(request.limit) })
        if (request.endTime !== undefined) query.set('endTime', String(request.endTime))
        const raw = await this.readJson('spot', '/api/v3/klines', query, signal)
        this.check(signal)
        return parseSpotCandles(request.symbol, exchangeInfo, raw, Date.now())
      })
    })
  }

  /**
   * 读取BTC或ETH指定到期顺序的币安期权链，不混合跨期持仓。
   * @param request - BTC或ETH标的及1至5的未来到期顺序。
   * @param signal - 仅取消本消费者。
   * @returns 单一期权到期日；缺失持仓保持null。
   */
  optionChain(request: OptionChainRequest, signal: AbortSignal): Promise<MarketOptionChain> {
    return this.run(signal, async () => {
      if (this.settings.markets.length === 0) throw new CandleDataError('disabled', '公开行情读取未启用')
      if (!Number.isSafeInteger(request.expiryRank) || request.expiryRank < 1 || request.expiryRank > 5) {
        throw new CandleDataError('unavailable', '期权到期顺序必须为 1 至 5')
      }
      return this.cached('options', JSON.stringify(request), signal, async () => {
        // 到期切换最多重读一次；旧期限的OI不能贴到新选中的期权链。
        for (let attempt = 0; attempt < 2; attempt++) {
          const exchangeInfo = await this.readJson('options', '/eapi/v1/exchangeInfo', new URLSearchParams(), signal)
          this.check(signal)
          const selected = selectOptionExpiry(request.underlying, request.expiryRank, exchangeInfo, Date.now())
          const query = new URLSearchParams({ underlyingAsset: request.underlying, expiration: selected.expiration })
          const raw = await this.readJson('options', '/eapi/v1/openInterest', query, signal)
          this.check(signal)
          const observedAt = Date.now()
          const current = selectOptionExpiry(request.underlying, request.expiryRank, exchangeInfo, observedAt)
          if (current.expiryDate !== selected.expiryDate) continue
          return parseOptionChain(request.underlying, request.expiryRank, exchangeInfo, raw, observedAt)
        }
        throw new CandleDataError('unavailable', '期权到期顺序在读取期间持续变化，请重新读取')
      })
    })
  }

  /**
   * 清除所有内存历史并等待已启动的读取结束；调用方先中止lifetime。
   * @returns 所有本读取器操作完成后的收尾承诺。
   */
  async close(): Promise<void> {
    this.cache.clear()
    this.books.clear()
    await Promise.allSettled([...this.requests, ...this.bookQueues.values()])
    this.bookQueues.clear()
  }

  private queueBook(key: string, signal: AbortSignal, read: () => Promise<MarketDepthHistory>): Promise<MarketDepthHistory> {
    const previous = this.bookQueues.get(key) ?? Promise.resolve()
    const pending = previous.then(() => {
      this.check(signal)
      return read()
    })
    const settled = pending.then(() => {}, () => {})
    this.bookQueues.set(key, settled)
    void settled.then(() => { if (this.bookQueues.get(key) === settled) this.bookQueues.delete(key) })
    const combined = AbortSignal.any([this.lifetime, signal])
    return new Promise<MarketDepthHistory>((resolve, reject) => {
      const listener = addAbortListener(combined, () => {
        const reason: unknown = combined.reason
        reject(reason instanceof Error ? reason : new Error('盘口消费者已取消', { cause: reason }))
      })
      void pending.then(resolve, reject).finally(() => { listener[Symbol.dispose]() })
    })
  }

  private async sampleBook(key: string, contract: MarketContract, signal: AbortSignal): Promise<MarketDepthHistory> {
    const cached = this.books.get(key)
    if (cached && Date.now() - cached.lastReadAt < this.settings.bookSampleIntervalMs) {
      this.touchBook(key, cached)
      return cached.history
    }
    const query = new URLSearchParams({ symbol: contract.symbol, limit: '1000' })
    const raw = await this.readJson('usdm', '/fapi/v1/depth', query, signal)
    this.check(signal)
    const observedAt = Date.now()
    const snapshot = parseDepth(contract, raw, observedAt)
    const previous = this.books.get(key)
    const latest = previous?.history.snapshots.at(-1)
    const snapshots = previous && latest && snapshot.updateId <= latest.updateId
      ? previous.history.snapshots
      : [...(previous?.history.snapshots ?? []), snapshot].slice(-this.settings.bookSampleMaxEntries)
    const history: MarketDepthHistory = {
      product: 'usdm', symbol: contract.symbol, baseAsset: contract.baseAsset, quoteAsset: contract.quoteAsset,
      sampleIntervalMs: this.settings.bookSampleIntervalMs,
      startedAt: previous?.history.startedAt ?? observedAt, snapshots, updatedAt: observedAt,
    }
    this.touchBook(key, { history, lastReadAt: observedAt })
    return history
  }

  private check(signal: AbortSignal): void {
    this.lifetime.throwIfAborted()
    signal.throwIfAborted()
  }

  private async run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    this.check(signal)
    const pending = operation()
    this.requests.add(pending)
    try {
      return await pending
    } catch (error) {
      this.check(signal)
      if (error instanceof CandleDataError || error instanceof DepthDataError || error instanceof AggregateTradesDataError) throw error
      throw new CandleDataError('unavailable', `公开行情请求失败：${String(error)}`)
    } finally {
      this.requests.delete(pending)
    }
  }

  private async cached<K extends keyof ResultMap>(
    kind: K, queryKey: string, signal: AbortSignal, read: () => Promise<ResultMap[K]>,
  ): Promise<ResultMap[K]> {
    this.check(signal)
    const key = JSON.stringify([kind, queryKey])
    const cached = this.cache.get(key)
    // 键含结果种类，同键只由本调用的read产生对应类型。
    if (cached && Date.now() - cached.updatedAt < this.settings.analyticsCacheTtlMs) return cached.value as ResultMap[K]
    this.cache.delete(key)
    const value = await read()
    this.check(signal)
    this.cache.set(key, { value, updatedAt: Date.now() })
    if (this.cache.size > this.settings.analyticsCacheMaxEntries) this.cache.delete(this.cache.keys().next().value as string)
    return value
  }

  private touchBook(key: string, state: BookState): void {
    this.books.delete(key)
    this.books.set(key, state)
    if (this.books.size > this.settings.bookMarketMaxEntries) this.books.delete(this.books.keys().next().value as string)
  }

  private validateTrades(request: AggregateTradeRequest): void {
    const { startTime, endTime, fromId } = request
    const hasTime = startTime !== undefined || endTime !== undefined
    if (fromId !== undefined && (!validTime(fromId) || hasTime)) {
      throw new AggregateTradesDataError('unavailable', '聚合成交起始编号必须是非负整数，且不得与时间区间混用')
    }
    if (!hasTime) return
    if (startTime === undefined || endTime === undefined || !validTime(startTime) || !validTime(endTime)
      || endTime < startTime || endTime - startTime >= hourMs) {
      throw new AggregateTradesDataError('unavailable', '聚合成交必须提供完整时间区间，跨度须小于 1 小时')
    }
    if (startTime < Date.now() - tradeHistoryMs) throw new AggregateTradesDataError('unavailable', '聚合成交时间区间只支持最近 48 小时')
  }
}
