/** 免费指标的独立补充来源；按可见窗口采集，不混入同合约周期来源。 */
import type { AggregateTradeRequest, CandleRequest, MarketAggregateTrade, MarketAggregateTrades, MarketCandle, MarketCandles, MarketDepthHistory, MarketDepthRequest, MarketOptionChain, MarketSpotCandles, OptionChainRequest, SpotCandleRequest } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorInstance, IndicatorRuntimeConfig, IndicatorSupplementalFrame, IndicatorSupplementalSource, IndicatorTradeWindow } from '../indicators/types.ts'
import { text } from './locale.ts'
import { FreeDataRequestError } from './free-data.ts'

/** 浏览器严格解码后的五种公开读取，取消信号属于本次消费者。 */
export interface FreeDataClient {
  /**
   * 读取当前完整合约的真实盘口采样。
   * @param request - 当前完整合约。
   * @param signal - 消费者取消信号。
   * @returns 本地真实盘口采样。
   */
  depth(request: MarketDepthRequest, signal: AbortSignal): Promise<MarketDepthHistory>
  /**
   * 读取一页真实聚合成交。
   * @param request - 互斥的时间窗口或起始编号。
   * @param signal - 消费者取消信号。
   * @returns 最多1000笔真实聚合成交。
   */
  aggregateTrades(request: AggregateTradeRequest, signal: AbortSignal): Promise<MarketAggregateTrades>
  /**
   * 读取由现货元信息确认的完整交易对。
   * @param request - 现货交易对与真实周期。
   * @param signal - 消费者取消信号。
   * @returns 真实现货K线。
   */
  spotCandles(request: SpotCandleRequest, signal: AbortSignal): Promise<MarketSpotCandles>
  /**
   * 读取单一到期日的真实期权链。
   * @param request - 标的及从1开始的到期序号。
   * @param signal - 消费者取消信号。
   * @returns 单一到期日的真实期权链。
   */
  optionChain(request: OptionChainRequest, signal: AbortSignal): Promise<MarketOptionChain>
  /**
   * 读取第二合约的同周期真实K线。
   * @param request - 第二合约的完整身份。
   * @param signal - 消费者取消信号。
   * @returns 同周期真实参考K线。
   */
  candles(request: CandleRequest, signal: AbortSignal): Promise<MarketCandles>
}

const hour = 3_600_000
const tradePageSize = 1000
const tradeKinds = new Set(['footprint', 'footprint-statistics', 'swing-volume-profile', 'tpo'])
const depthKinds = new Set(['large-orders', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions'])
interface Slot<Data> {
  readonly key: string
  readonly generation: number
  status: IndicatorSupplementalSource<Data>['status']
  data: Data | null
  error: string | null
  request: AbortController | undefined
  dirty: boolean
}
interface Window { readonly from: number; readonly to: number }
type TradeInstance = Extract<IndicatorInstance, { kind: 'footprint' | 'footprint-statistics' | 'swing-volume-profile' | 'tpo' }>

/** 一个补充来源槽拥有完整身份、请求和代次；普通刷新不会取消在途分页。 */
export class FreeDataController {
  private readonly lifetime = new AbortController()
  private readonly generations = new Map<string, number>()
  private market: MarketCandles | undefined
  private trades: Slot<IndicatorTradeWindow> | undefined
  private depth: Slot<MarketDepthHistory> | undefined
  private spot: Slot<MarketSpotCandles> | undefined
  private options: Slot<MarketOptionChain> | undefined
  private reference: Slot<MarketCandles> | undefined
  private tradeWindow: Window | undefined
  private referenceInstance: Extract<IndicatorInstance, { kind: 'smt-divergence' }> | undefined
  private optionInstance: Extract<IndicatorInstance, { kind: 'max-pain' }> | undefined
  private pageHidden = false
  private available: boolean

  constructor(
    private readonly config: IndicatorRuntimeConfig,
    private readonly publish: (frame: IndicatorSupplementalFrame) => void,
    private readonly document: Document,
    private readonly client: FreeDataClient,
  ) {
    const window = document.defaultView
    if (window === null) throw new Error(text.detail.missingWindow)
    const signal = this.lifetime.signal
    document.addEventListener('visibilitychange', () => { this.synchronize() }, { signal })
    window.addEventListener('pagehide', () => { this.pageHidden = true; this.synchronize() }, { signal })
    window.addEventListener('pageshow', () => { this.pageHidden = false; this.synchronize() }, { signal })
    this.available = this.active()
  }

  private active(): boolean {
    return !this.lifetime.signal.aborted && !this.pageHidden && this.document.visibilityState !== 'hidden'
  }

  private cancel<Data>(slot: Slot<Data> | undefined): void {
    slot?.request?.abort()
    if (slot !== undefined) { slot.request = undefined; slot.dirty = true }
  }

  private cancelAll(): void {
    this.cancel(this.trades); this.cancel(this.depth); this.cancel(this.spot); this.cancel(this.options); this.cancel(this.reference)
  }

  private synchronize(): void {
    const available = this.active()
    if (available === this.available) return
    this.available = available
    if (!available) this.cancelAll()
    else { this.start(); this.emit() }
  }

  private source<Data>(slot: Slot<Data>): IndicatorSupplementalSource<Data> {
    return { status: slot.status, data: slot.data, error: slot.error, generation: slot.generation }
  }

  private emit(): void {
    this.publish({ ...(this.trades === undefined ? {} : { trades: this.source(this.trades) }),
      ...(this.depth === undefined ? {} : { depth: this.source(this.depth) }),
      ...(this.spot === undefined ? {} : { spot: this.source(this.spot) }),
      ...(this.options === undefined ? {} : { options: this.source(this.options) }),
      ...(this.reference === undefined ? {} : { reference: this.source(this.reference) }) })
  }

  private use<Data>(name: string, current: Slot<Data> | undefined, instances: readonly IndicatorInstance[], reset: boolean,
    refresh: boolean, unavailable: string | undefined): Slot<Data> | undefined {
    if (instances.length === 0) { this.cancel(current); return undefined }
    const market = this.market as MarketCandles
    const key = JSON.stringify([market.product, market.symbol, market.interval,
      [...instances].sort((left, right) => left.kind.localeCompare(right.kind)).map(instance => [instance.kind, instance.parameters])])
    let slot = current
    if (slot === undefined || slot.key !== key || reset) {
      this.cancel(slot)
      const generation = (this.generations.get(name) ?? -1) + 1
      this.generations.set(name, generation)
      slot = { key, generation, data: null, error: null, status: 'loading', request: undefined, dirty: true }
    } else if (refresh) slot.dirty = true
    const error = this.config.analytics === undefined ? text.analytics.missingConfig : unavailable
    if (error !== undefined) {
      this.cancel(slot); slot.status = 'unavailable'; slot.error = error; slot.dirty = false
    } else if (slot.status === 'unavailable') { slot.status = 'loading'; slot.error = null; slot.dirty = true }
    return slot
  }

  private window(instances: readonly TradeInstance[]): { window: Window | undefined; error: string | undefined } {
    if (instances.length === 0) return { window: undefined, error: undefined }
    const market = this.market as MarketCandles
    const bars = Math.max(...instances.map(instance => instance.parameters.bars))
    const closed = market.candles.filter(candle => candle.closeTime < Date.now()).slice(-bars)
    const first = closed.at(0)
    const last = closed.at(-1)
    if (first === undefined || last === undefined) return { window: undefined, error: text.analytics.invalidWindow }
    const window = { from: first.openTime, to: last.closeTime }
    if (window.from < Date.now() - 48 * hour) return { window, error: text.analytics.tradeWindowExpired }
    if (this.config.analytics !== undefined && window.to - window.from + 1 > this.config.analytics.maxTradeWindowMs) {
      return { window, error: text.analytics.tradeWindowTooWide }
    }
    return { window, error: undefined }
  }

  private async run<Data>(slot: Slot<Data> | undefined, current: () => Slot<Data> | undefined,
    read: (signal: AbortSignal) => Promise<Data>): Promise<void> {
    if (slot === undefined || !slot.dirty || slot.request !== undefined || slot.status === 'unavailable') return
    const request = new AbortController()
    slot.request = request; slot.dirty = false; slot.status = 'loading'; slot.error = null
    const valid = () => this.active() && current() === slot && slot.request === request
    try {
      const data = await read(request.signal)
      if (!valid()) return
      slot.data = data; slot.status = 'ready'; this.emit()
    } catch (error) {
      if (!valid()) return
      slot.error = error instanceof Error ? error.message : String(error)
      slot.status = error instanceof FreeDataRequestError && (error.status === 400 || error.status === 404) ? 'unavailable' : 'error'
      this.emit()
    } finally {
      if (slot.request === request) slot.request = undefined
      this.restart(slot, current)
    }
  }

  private restart<Data>(slot: Slot<Data>, current: () => Slot<Data> | undefined): void {
    if (this.active() && current() === slot && slot.dirty) this.start()
  }

  private async readTrades(market: MarketCandles, window: Window, previous: IndicatorTradeWindow | null,
    signal: AbortSignal): Promise<IndicatorTradeWindow> {
    const resources = this.config.analytics as NonNullable<IndicatorRuntimeConfig['analytics']>
    const reuse = previous !== null && previous.requestedFrom <= window.from && previous.requestedTo <= window.to
      && previous.coveredFrom <= window.from && previous.coveredTo >= window.from - 1
    const retained = reuse ? previous.trades.filter(trade => trade.time >= window.from && trade.time <= window.to) : []
    const result = new Map(retained.map(trade => [trade.id, trade]))
    let coveredTo = reuse ? Math.min(window.to, previous.coveredTo) : window.from - 1
    let cursor = reuse ? previous.trades.at(-1)?.id : undefined
    let lastTime = reuse ? previous.trades.at(-1)?.time : undefined
    if (cursor !== undefined) cursor = cursor + 1 as MarketAggregateTrade['id']
    let pages = 0
    let limited = false
    while (coveredTo < window.to) {
      if (pages >= resources.maxTradePages || result.size >= resources.maxTrades) { limited = true; break }
      const startTime = Math.max(window.from, coveredTo + 1)
      const endTime = Math.min(window.to, startTime + hour - 1)
      const query: AggregateTradeRequest = cursor === undefined
        ? { product: market.product, symbol: market.symbol, startTime, endTime }
        : { product: market.product, symbol: market.symbol, fromId: cursor }
      const page = await this.client.aggregateTrades(query, signal)
      signal.throwIfAborted()
      pages += 1
      const last = page.trades.at(-1)
      if (last !== undefined && cursor !== undefined && last.id < cursor) throw new Error(text.analytics.pageDidNotAdvance)
      const first = page.trades.at(0)
      if (first !== undefined && lastTime !== undefined && first.time < lastTime) throw new Error(text.freeData.invalidResponse)
      if (last !== undefined) lastTime = last.time
      for (const trade of page.trades) {
        if (trade.time < window.from || trade.time > window.to) continue
        if (result.size === resources.maxTrades) { limited = true; break }
        result.set(trade.id, trade)
      }
      const accepted = [...result.values()].at(-1)
      if (result.size >= resources.maxTrades) limited = true
      // 页尾毫秒可能还有未读取的同毫秒成交，只有ID游标可继续证明覆盖完整性。
      if (limited) { coveredTo = Math.max(coveredTo, (accepted as MarketAggregateTrade).time - 1); break }
      if (last !== undefined && last.time > window.to || cursor !== undefined && page.trades.length < tradePageSize) {
        coveredTo = window.to
      } else if (page.trades.length < tradePageSize) {
        coveredTo = endTime; cursor = undefined
      } else {
        coveredTo = Math.max(coveredTo, (last as MarketAggregateTrade).time - 1)
        cursor = (last as MarketAggregateTrade).id + 1 as MarketAggregateTrade['id']
      }
    }
    return { product: 'usdm', symbol: market.symbol, baseAsset: market.contract.baseAsset, quoteAsset: market.contract.quoteAsset,
      trades: [...result.values()], requestedFrom: window.from, requestedTo: window.to, coveredFrom: window.from,
      coveredTo, complete: coveredTo >= window.to && !limited, limited }
  }

  private async readCandleWindow<Data extends { readonly candles: readonly MarketCandle[] }>(count: number, pageLimit: number,
    endTime: number, previous: Data | null, read: (limit: number, end: number) => Promise<Data>, signal: AbortSignal): Promise<Data> {
    const latest = await read(Math.min(pageLimit, count), endTime)
    signal.throwIfAborted()
    if (latest.candles.length === 0 && previous !== null && previous.candles.length !== 0) throw new Error(text.detail.emptyRefresh)
    let candles = [...new Map([...(previous?.candles ?? []), ...latest.candles]
      .filter(candle => candle.openTime <= endTime).map(candle => [candle.openTime, candle])).values()]
      .sort((left, right) => left.openTime - right.openTime).slice(-count)
    let page = latest
    while (candles.length < count && candles.length !== 0 && (candles[0] as MarketCandle).openTime > 0 && page.candles.length !== 0) {
      const oldest = (candles[0] as MarketCandle).openTime
      page = await read(Math.min(pageLimit, count - candles.length), oldest - 1)
      signal.throwIfAborted()
      if (page.candles.length !== 0 && (page.candles[0] as MarketCandle).openTime >= oldest) {
        throw new Error(text.analytics.pageDidNotAdvance)
      }
      candles = [...page.candles, ...candles].slice(-count)
    }
    return { ...latest, candles }
  }

  private start(): void {
    const market = this.market
    if (!this.active() || market === undefined) return
    const window = this.tradeWindow
    const slot = this.trades
    if (slot?.data !== null && slot?.data !== undefined && window !== undefined
      && slot.data.requestedFrom === window.from && slot.data.requestedTo === window.to && slot.status !== 'error'
      && (slot.data.complete || slot.data.trades.length >= (this.config.analytics as NonNullable<IndicatorRuntimeConfig['analytics']>).maxTrades)) slot.dirty = false
    if (window !== undefined) void this.run(slot, () => this.trades,
      signal => this.readTrades(market, window, slot?.data ?? null, signal))
    void this.run(this.depth, () => this.depth, signal => this.client.depth({ product: market.product, symbol: market.symbol }, signal))
    const last = market.candles.at(-1)
    if (last !== undefined) {
      const spot = this.spot
      void this.run(spot, () => this.spot, signal => this.readCandleWindow(Math.min(this.config.maxCandles, market.candles.length),
        500, last.closeTime, spot?.data ?? null, (limit, endTime) => this.client.spotCandles({ symbol: market.symbol,
          interval: market.interval, limit, endTime }, signal), signal))
      const reference = this.referenceInstance
      const source = this.reference
      if (reference !== undefined) void this.run(source, () => this.reference, signal => this.readCandleWindow(
        Math.min(this.config.maxCandles, market.candles.length + reference.parameters.left
          + reference.parameters.right + reference.parameters.maxSeparation), 500, last.closeTime, source?.data ?? null,
        (limit, endTime) => this.client.candles({ product: market.product, symbol: reference.parameters.peerSymbol,
          interval: market.interval, limit, endTime }, signal), signal))
    }
    const option = this.optionInstance
    if (option !== undefined) void this.run(this.options, () => this.options,
      signal => this.client.optionChain({ underlying: market.contract.baseAsset as 'BTC' | 'ETH', expiryRank: option.parameters.expiryRank }, signal))
  }

  /**
   * 按可见指标更新独立来源；同一批逐笔终点固定，普通主图刷新排在其后。
   * @param market - 当前完整合约与基础窗口。
   * @param instances - 当前指标参数和可见性。
   * @param reset - 主窗口重载时重建来源代次。
   */
  update(market: MarketCandles, instances: readonly IndicatorInstance[], reset: boolean): void {
    if (this.lifetime.signal.aborted) return
    const refresh = market !== this.market
    this.market = market
    const visible = instances.filter(instance => instance.visible)
    const selectedTrades = visible.filter((instance): instance is TradeInstance => tradeKinds.has(instance.kind))
    const requested = this.window(selectedTrades)
    const oldWindow = this.trades?.data
    const moved = requested.window !== undefined && oldWindow !== undefined && oldWindow !== null
      && (requested.window.from < oldWindow.requestedFrom || requested.window.to < oldWindow.requestedTo
        || requested.window.from > oldWindow.requestedTo + 1)
    this.tradeWindow = requested.window
    const unsupported = market.product === 'usdm' ? undefined : text.analytics.unsupportedProduct
    this.trades = this.use('trades', this.trades, selectedTrades, reset || moved, refresh, unsupported ?? requested.error)
    this.depth = this.use('depth', this.depth, visible.filter(instance => depthKinds.has(instance.kind)), reset, refresh,
      unsupported)
    this.spot = this.use('spot', this.spot, visible.filter(instance => instance.kind === 'spot-net-inflow'), reset, refresh,
      unsupported ?? (market.candles.length === 0 ? text.analytics.invalidWindow : undefined))
    this.optionInstance = visible.find(instance => instance.kind === 'max-pain')
    this.options = this.use('options', this.options, this.optionInstance === undefined ? [] : [this.optionInstance], reset, refresh,
      market.contract.baseAsset === 'BTC' || market.contract.baseAsset === 'ETH' ? undefined : text.analytics.unsupportedUnderlying)
    this.referenceInstance = visible.find(instance => instance.kind === 'smt-divergence')
    this.reference = this.use('reference', this.reference, this.referenceInstance === undefined ? [] : [this.referenceInstance], reset, refresh,
      market.candles.length === 0 ? text.analytics.invalidWindow : undefined)
    this.start(); this.emit()
  }

  /** 取消全部请求并释放页面监听；迟到成功和失败均不发布。 */
  dispose(): void { this.lifetime.abort(); this.cancelAll() }
}
