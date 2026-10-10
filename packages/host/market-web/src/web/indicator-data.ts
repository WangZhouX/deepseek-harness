/** 指标预热和真实高周期来源；页面更新驱动读取，取消后不再发布。 */
import type { CandleInterval, MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig, IndicatorSource, IndicatorSupplementalFrame } from '../indicators/types.ts'
import { decodeCandles } from './detail-data.ts'
import type { DetailQuery } from './detail-data.ts'
import { text } from './locale.ts'
import { FreeDataController } from './free-data-controller.ts'
import type { FreeDataClient } from './free-data-controller.ts'
import { freeDataClient } from './free-data.ts'

const day = 86_400_000
const intervalOrder: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
const openingMinutes: Readonly<Partial<Record<CandleInterval, number>>> = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }
interface Collection {
  candles: readonly MarketCandle[]
  status: IndicatorSource['status']
  error: string | null
  exhausted: boolean
  refresh: boolean
  request: AbortController | undefined
  generation: number
}
function collection(): Collection {
  return { candles: [], status: 'ready', error: null, exhausted: false, refresh: true, request: undefined, generation: 0 }
}
interface SourceRequirement { readonly left: number; readonly warmup: number; readonly recursive: boolean }
function merge(older: readonly MarketCandle[], newer: readonly MarketCandle[]): readonly MarketCandle[] {
  return [...new Map([...older, ...newer].map(candle => [candle.openTime, candle])).values()]
    .sort((left, right) => left.openTime - right.openTime)
}
/** 前值依赖真实UTC日历边界，月线不能用固定天数替代。 */
function previousStart(time: number, interval: CandleInterval): number {
  const date = new Date(time)
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  if (interval === '1M') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)
  if (interval === '1w') return midnight - ((date.getUTCDay() + 6) % 7 + 7) * day
  return midnight - day
}

/** 同一产品、完整合约和实际周期只拥有一条串行请求链。 */
export class IndicatorDataController {
  private readonly lifetime = new AbortController()
  private readonly history = collection()
  private readonly sources = new Map<CandleInterval, Collection>()
  private required = new Map<CandleInterval, SourceRequirement>()
  private market: MarketCandles | undefined
  private instances: readonly IndicatorInstance[] = []
  private configuration = ''
  private lastReset: MarketCandles | undefined
  private generation = 0
  private pageHidden = false
  private available = false
  private readonly freeData: FreeDataController
  private supplemental: IndicatorSupplementalFrame | undefined

  constructor(
    private readonly query: DetailQuery,
    private readonly config: IndicatorRuntimeConfig,
    private readonly publish: (frame: IndicatorFrame) => void,
    private readonly document: Document,
    client: FreeDataClient = freeDataClient,
  ) {
    const window = document.defaultView
    if (window === null) throw new Error(text.detail.missingWindow)
    const signal = this.lifetime.signal
    document.addEventListener('visibilitychange', () => { this.synchronize() }, { signal })
    window.addEventListener('pagehide', () => { this.pageHidden = true; this.synchronize() }, { signal })
    window.addEventListener('pageshow', () => { this.pageHidden = false; this.synchronize() }, { signal })
    this.available = this.active()
    this.freeData = new FreeDataController(config, (frame) => {
      const previous = this.supplemental
      this.supplemental = Object.keys(frame).length === 0 ? undefined : frame
      if (previous !== undefined || this.supplemental !== undefined) this.emit()
    }, document, client)
  }

  private active(): boolean {
    return !this.lifetime.signal.aborted && !this.pageHidden && this.document.visibilityState !== 'hidden'
  }

  private cancel(target: Collection): void {
    target.request?.abort()
    target.request = undefined
  }

  private cancelAll(): void {
    this.cancel(this.history)
    for (const source of this.sources.values()) this.cancel(source)
  }

  private synchronize(): void {
    const available = this.active()
    if (available === this.available) return
    this.available = available
    if (!available) this.cancelAll()
    else {
      for (const source of this.sources.values()) source.refresh = true
      this.start()
      this.emit()
    }
  }

  private historyCapacity(): number {
    return Math.max(0, this.config.maxCandles - (this.market as MarketCandles).candles.length)
  }

  private trimHistory(candles: readonly MarketCandle[]): readonly MarketCandle[] {
    const first = (this.market as MarketCandles).candles.at(0)
    const capacity = this.historyCapacity()
    return first === undefined || capacity === 0 ? [] : candles.filter(candle => candle.openTime < first.openTime).slice(-capacity)
  }

  private historyTarget(): { count: number; left: number } {
    const first = (this.market as MarketCandles).candles.at(0)
    if (first === undefined) return { count: 0, left: Infinity }
    let count = 0
    let left = Infinity
    for (const instance of this.instances) {
      if (!instance.visible || instance.kind === 'volume' || instance.kind === 'futures-net-inflow') continue
      if (['footprint', 'footprint-statistics', 'swing-volume-profile', 'tpo', 'large-orders', 'orderbook-profile',
        'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions', 'spot-net-inflow', 'max-pain'].includes(instance.kind)) continue
      if (instance.kind === 'smt-divergence') {
        count = Math.max(count, instance.parameters.left + instance.parameters.right + instance.parameters.maxSeparation)
        continue
      }
      if (instance.kind === 'opening-range') {
        const duration = openingMinutes[this.query.interval]
        if (duration !== undefined && instance.parameters.minutes % duration === 0) {
          left = Math.min(left, Math.floor(first.openTime / day) * day)
        }
        continue
      }
      if (instance.kind === 'cvd-divergence') {
        if (this.query.product === 'usdm' && intervalOrder.indexOf(this.query.interval) <= intervalOrder.indexOf('1d')) {
          left = Math.min(left, Math.floor(first.openTime / day) * day)
        }
        continue
      }
      if (instance.kind === 'vwap') {
        if (this.query.product === 'usdm' && intervalOrder.indexOf(this.query.interval) <= intervalOrder.indexOf('1d')) {
          count = this.config.warmupCandles
          left = Math.min(left, Math.floor(first.openTime / day) * day)
        }
      } else if (!['previous-levels', 'higher-candles', 'pivots', 'key-levels', 'mtf-macd', 'mtf-supertrend',
        'multi-timeframe-structure'].includes(instance.kind)) count = this.config.warmupCandles
    }
    const sameInterval = this.required.get(this.query.interval)
    left = Math.min(left, sameInterval?.left ?? Infinity)
    count = Math.max(count, sameInterval?.warmup ?? 0)
    return { count: Math.min(count, this.historyCapacity()), left }
  }

  private historyCursor(): number | undefined {
    const first = (this.market as MarketCandles).candles.at(0)
    const target = this.historyTarget()
    const oldest = this.history.candles.at(0)?.openTime ?? first?.openTime
    return oldest !== undefined && oldest > 0 && !this.history.exhausted && this.history.candles.length < this.historyCapacity()
      && (this.history.candles.length < target.count || oldest > target.left) ? oldest : undefined
  }

  private emit(): void {
    const market = this.market
    if (market === undefined) return
    const sources: IndicatorSource[] = [...this.required.keys()].map((interval) => {
      if (interval === this.query.interval) return { interval, status: this.history.status,
        candles: merge(this.history.candles, market.candles), error: this.history.error, generation: this.generation }
      const source = this.sources.get(interval) as Collection
      return { interval, status: source.status, candles: source.candles, error: source.error, generation: source.generation }
    })
    this.publish({ market, history: this.history.candles, historyStatus: this.history.status,
      historyError: this.history.error, sources, now: Date.now(), generation: this.generation,
      ...(this.supplemental === undefined ? {} : { supplemental: this.supplemental }) })
  }

  private current(target: Collection, request: AbortController): boolean {
    return this.active() && target.request === request
  }

  private async read(interval: CandleInterval, endTime: number, request: AbortController): Promise<readonly MarketCandle[]> {
    const params = new URLSearchParams({ product: this.query.product, symbol: this.query.symbol, interval, limit: '500', endTime: String(endTime) })
    const response = await fetch(`api/market/candles?${params}`, { signal: request.signal, credentials: 'same-origin' })
    if (!response.ok) throw new Error(response.status === 404
      ? `${text.detail.unavailable} (${response.status})` : `${text.detail.requestFailed} (${response.status})`)
    return decodeCandles(await response.json(), { product: this.query.product, symbol: this.query.symbol, interval, endTime }).candles
  }

  private start(): void {
    if (!this.active() || this.market === undefined) return
    if (this.historyCursor() !== undefined && this.history.request === undefined) void this.loadHistory()
    else if (this.history.request === undefined && this.history.status !== 'error') this.history.status = 'ready'
    for (const [interval, source] of this.sources) {
      if (source.request === undefined && (source.refresh || this.sourceCursor(interval, source) !== undefined)) {
        void this.loadSource(interval, source)
      }
    }
  }

  private async loadHistory(): Promise<void> {
    const target = this.history
    const request = new AbortController()
    target.request = request
    target.status = 'loading'
    target.error = null
    try {
      for (let oldest = this.historyCursor(); oldest !== undefined; oldest = this.historyCursor()) {
        const candles = await this.read(this.query.interval, oldest - 1, request)
        if (!this.current(target, request)) return
        target.candles = this.trimHistory(merge(candles, target.candles))
        target.exhausted = candles.length === 0
      }
      target.status = 'ready'
      this.emit()
    } catch (error) {
      if (this.current(target, request)) {
        target.status = 'error'
        target.error = error instanceof Error ? error.message : String(error)
        this.emit()
      }
    } finally {
      if (target.request === request) target.request = undefined
    }
  }

  private sourceCursor(interval: CandleInterval, source: Collection): number | undefined {
    const oldest = source.candles.at(0)
    const requirement = this.required.get(interval) as SourceRequirement
    const first = (this.market as MarketCandles).candles[0] as MarketCandle
    const warmup = source.candles.filter(candle => candle.closeTime < first.openTime).length
    return oldest !== undefined && oldest.openTime > 0 && (oldest.openTime > requirement.left || warmup < requirement.warmup)
      && source.candles.length < this.config.maxCandles && !source.exhausted ? oldest.openTime : undefined
  }

  private validateSourceSequence(interval: CandleInterval, candles: readonly MarketCandle[], following: MarketCandle | undefined): void {
    if (!(this.required.get(interval) as SourceRequirement).recursive) return
    const last = candles.at(-1)
    if (candles.some((candle, index) => index > 0 && (candles[index - 1] as MarketCandle).closeTime + 1 !== candle.openTime)
      || last !== undefined && following !== undefined && last.closeTime + 1 !== following.openTime) {
      throw new Error(text.detail.invalidResponse)
    }
  }

  private async loadSource(interval: CandleInterval, target: Collection): Promise<void> {
    const request = new AbortController()
    target.request = request
    target.status = 'loading'
    target.error = null
    try {
      while (true) {
        const oldest = this.sourceCursor(interval, target)
        if (target.refresh) {
          target.refresh = false
          const last = (this.market as MarketCandles).candles.at(-1) as MarketCandle
          const candles = await this.read(interval, last.closeTime, request)
          if (!this.current(target, request)) return
          this.validateSourceSequence(interval, candles, undefined)
          const previousLast = target.candles.at(-1)
          // 最新页与旧页已断开时从最新连续窗口重新左分页，不能把缺口当作完整历史。
          const first = candles.at(0)
          const connected = previousLast === undefined || first === undefined || first.openTime <= previousLast.closeTime + 1
          const merged = merge(connected ? target.candles : [], candles).slice(-this.config.maxCandles)
          this.validateSourceSequence(interval, merged, undefined)
          target.candles = merged
          if (!connected) { target.exhausted = false; target.generation += 1 }
          if (candles.length === 0 && target.candles.length !== 0) throw new Error(text.detail.emptyRefresh)
        } else if (oldest !== undefined) {
          const candles = await this.read(interval, oldest - 1, request)
          if (!this.current(target, request)) return
          this.validateSourceSequence(interval, candles, target.candles[0])
          target.candles = merge(candles, target.candles).slice(-this.config.maxCandles)
          target.exhausted = candles.length === 0
        } else break
      }
      target.status = 'ready'
      this.emit()
    } catch (error) {
      if (this.current(target, request)) {
        target.refresh = true
        target.status = 'error'
        target.error = error instanceof Error ? error.message : String(error)
        this.emit()
      }
    } finally {
      if (target.request === request) target.request = undefined
    }
  }

  private requireSource(interval: CandleInterval, left: number, warmup: number, recursive: boolean): void {
    const existing = this.required.get(interval)
    this.required.set(interval, { left: Math.min(existing?.left ?? Infinity, left), warmup: Math.max(existing?.warmup ?? 0, warmup),
      recursive: recursive || (existing?.recursive ?? false) })
    if (interval !== this.query.interval && !this.sources.has(interval)) this.sources.set(interval, collection())
  }

  /**
   * 主窗口刷新、历史前插或指标设置变更；只有真实重载增加计算代次。
   * @param market - 当前可视K线窗口。
   * @param instances - 当前指标实例及其可见性和参数。
   * @param reset - 新载入的主窗口是否需要重置预热和辅助来源。
   */
  update(market: MarketCandles, instances: readonly IndicatorInstance[], reset: boolean): void {
    if (this.lifetime.signal.aborted) return
    const previous = this.market
    const configuration = JSON.stringify(instances.map(instance => [instance.kind, instance.visible, instance.parameters]))
    const changed = configuration !== this.configuration
    const reloaded = reset && market !== this.lastReset
    if (reloaded || changed) this.cancelAll()
    if (reloaded) {
      if (previous !== undefined) this.generation += 1
      this.lastReset = market
      Object.assign(this.history, collection())
      this.sources.clear()
    }
    this.market = market
    this.instances = instances
    this.configuration = configuration
    this.history.candles = this.trimHistory(merge(this.history.candles, reloaded ? [] : previous?.candles ?? []))
    this.required = new Map()
    const first = market.candles.at(0)
    for (const instance of instances) {
      if (!instance.visible || first === undefined) continue
      if (instance.kind === 'multi-timeframe-structure') {
        const { period1, period2, period3, left, right } = instance.parameters
        const warmup = Math.min(this.config.maxCandles, this.config.warmupCandles + left + right + 1)
        for (const interval of [period1, period2, period3]) this.requireSource(interval, first.openTime, warmup, true)
        continue
      }
      const recursive = instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend'
      let interval: CandleInterval
      if (instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend') interval = instance.parameters.timeframe
      else if (instance.kind === 'previous-levels' || instance.kind === 'higher-candles'
        || instance.kind === 'pivots' || instance.kind === 'key-levels') interval = instance.parameters.period
      else continue
      const order = intervalOrder.indexOf(interval) - intervalOrder.indexOf(this.query.interval)
      if (order < 0 || (order === 0 && (instance.kind === 'higher-candles' || recursive))) continue
      const left = instance.kind === 'previous-levels' || instance.kind === 'pivots' || instance.kind === 'key-levels'
        ? previousStart(first.openTime, interval) : first.openTime
      this.requireSource(interval, left, recursive ? Math.min(this.config.warmupCandles, this.config.maxCandles) : 0, recursive)
    }
    for (const [interval, source] of this.sources) {
      if (!this.required.has(interval)) { this.cancel(source); this.sources.delete(interval) }
      else if (previous !== market || changed) source.refresh = true
    }
    if (this.historyCursor() === undefined && this.history.request === undefined) { this.history.status = 'ready'; this.history.error = null }
    this.start()
    this.freeData.update(market, instances, reloaded)
    this.emit()
  }

  /** 释放所有监听和请求；迟到结果保持静默。 */
  dispose(): void {
    this.lifetime.abort()
    this.cancelAll()
    this.freeData.dispose()
  }
}
