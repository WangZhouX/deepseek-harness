/** K线查询的数据与请求生命周期；历史和最新窗口各自拥有取消控制器。 */
import type { CandleInterval, MarketAmount, MarketCandle, MarketCandles, MarketContract, MarketProduct, MarketSource } from '@deepseek-ai/dsh-host-market-binance'
import { decodeSnapshot } from './decode.ts'
import { text } from './locale.ts'

/** 当前图表对应的产品、完整合约代码和周期。 */
export interface DetailQuery {
  readonly product: MarketProduct
  readonly symbol: string
  readonly interval: CandleInterval
  readonly endTime?: number
}
/** 页面读取状态；data 为空时尚未成功读取。 */
export interface DetailDataState {
  readonly data: MarketCandles | null
  readonly mode: 'initial' | 'history' | 'latest'
  readonly loading: boolean
  readonly historyLoading: boolean
  readonly historyExhausted: boolean
  readonly historyLimited: boolean
  readonly error: string | null
  readonly historyError: string | null
  readonly reloaded: boolean
}

function invalid(): never { throw new Error(text.detail.invalidResponse) }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : invalid()
}
function timestamp(value: unknown): number {
  const parsed = number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : invalid()
}
function amount(value: unknown, unit: string, kind: MarketAmount['kind']): MarketAmount {
  const row = record(value)
  const quantity = number(row.value)
  if (quantity < 0 || row.unit !== unit || row.kind !== kind) return invalid()
  return { value: quantity, unit, kind }
}
function nullableAmount(value: unknown, unit: string, kind: MarketAmount['kind']): MarketAmount | null {
  return value === null ? null : amount(value, unit, kind)
}
function takerAmount(value: unknown, total: MarketAmount | null): MarketAmount | null {
  if (value === undefined || value === null) return null
  if (total === null) return invalid()
  const parsed = amount(value, total.unit, total.kind)
  if (parsed.value > total.value) return invalid()
  return parsed
}
function candle(value: unknown, contract: MarketContract): MarketCandle {
  const row = record(value)
  const openTime = timestamp(row.openTime)
  const closeTime = timestamp(row.closeTime)
  const open = number(row.open)
  const high = number(row.high)
  const low = number(row.low)
  const close = number(row.close)
  if (closeTime < openTime || low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) return invalid()
  const volume = contract.product === 'usdm' ? amount(row.volume, contract.baseAsset, 'base-asset') : amount(row.volume, 'contract', 'contracts')
  const quoteVolume = nullableAmount(row.quoteVolume, contract.quoteAsset, 'quote-asset')
  return { openTime, closeTime, open, high, low, close, volume, quoteVolume,
    baseVolume: nullableAmount(row.baseVolume, contract.baseAsset, 'base-asset'),
    takerBuyVolume: takerAmount(row.takerBuyVolume, contract.product === 'usdm' ? volume : null),
    takerBuyQuoteVolume: takerAmount(row.takerBuyQuoteVolume, contract.product === 'usdm' ? quoteVolume : null),
  }
}
/**
 * 校验 HTTP K线响应。
 * @param value - JSON 值。
 * @param query - 当前请求身份和历史上限。
 * @returns 已验证的 K线窗口。
 */
export function decodeCandles(value: unknown, query: DetailQuery): MarketCandles {
  const row = record(value)
  if (row.product !== query.product || row.symbol !== query.symbol || row.interval !== query.interval) return invalid()
  const snapshot = decodeSnapshot({ contracts: [row.contract], sources: [row.source], updatedAt: row.updatedAt })
  // decodeSnapshot 校验上方传入的单元素数组，不改变数组长度。
  const contract = snapshot.contracts[0] as MarketContract
  const source = snapshot.sources[0] as MarketSource
  if (contract.id !== `${query.product}:${query.symbol}` || contract.product !== query.product || contract.symbol !== query.symbol
    || source.product !== query.product || !Array.isArray(row.candles)) return invalid()
  const candles = row.candles.map((value: unknown) => candle(value, contract))
  let previous = -1
  for (const entry of candles) {
    if (entry.openTime <= previous || (query.endTime !== undefined && entry.openTime > query.endTime)) return invalid()
    previous = entry.openTime
  }
  return { product: query.product, symbol: query.symbol, interval: query.interval,
    contract, source, candles, updatedAt: timestamp(row.updatedAt) }
}

function merge(older: readonly MarketCandle[], newer: readonly MarketCandle[]): readonly MarketCandle[] {
  const rows = new Map([...older, ...newer].map(entry => [entry.openTime, entry]))
  return [...rows.values()].sort((left, right) => left.openTime - right.openTime)
}

/** 同一页面内独立管理最新轮询与历史读取。 */
export class DetailDataController {
  private state: DetailDataState = { data: null, mode: 'initial', loading: false, historyLoading: false,
    historyExhausted: false, historyLimited: false, error: null, historyError: null, reloaded: false }
  private readonly lifetime = new AbortController()
  private latestRequest: AbortController | undefined
  private historyRequest: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private active = false
  private started = false
  private pageHidden = false
  // 自动刷新窗口为一页；只有用户向左加载时扩大保留数量。
  private capacity = 500

  constructor(
    private readonly query: DetailQuery,
    private readonly intervalMs: number,
    private readonly publish: (state: DetailDataState) => void,
    private readonly document: Document,
    private readonly maxCandles: number,
  ) { this.capacity = Math.min(500, maxCandles) }

  private update(patch: Partial<DetailDataState>): void {
    this.state = { ...this.state, ...patch }
    this.publish(this.state)
  }

  private synchronize(): void {
    const next = !this.pageHidden && this.document.visibilityState !== 'hidden'
    if (next === this.active) return
    this.active = next
    if (next) void this.retry()
    else {
      this.cancelRequests()
      this.update({ loading: false, historyLoading: false })
    }
  }

  private cancelRequests(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.latestRequest?.abort()
    this.historyRequest?.abort()
    this.latestRequest = undefined
    this.historyRequest = undefined
  }

  private async read(request: AbortController, endTime?: number): Promise<MarketCandles> {
    const params = new URLSearchParams({ product: this.query.product, symbol: this.query.symbol, interval: this.query.interval, limit: '500' })
    if (endTime !== undefined) params.set('endTime', String(endTime))
    const response = await fetch(`api/market/candles?${params}`, { signal: request.signal, credentials: 'same-origin' })
    if (!response.ok) throw new Error(response.status === 404 ? `${text.detail.unavailable} (${response.status})` : `${text.detail.requestFailed} (${response.status})`)
    return decodeCandles(await response.json(), { ...this.query, ...(endTime === undefined ? {} : { endTime }) })
  }

  private current(request: AbortController): boolean {
    return this.active && !this.lifetime.signal.aborted && !request.signal.aborted
  }

  /** 开始读取；重复调用不增加请求。 */
  start(): void {
    if (this.started || this.lifetime.signal.aborted) return
    this.started = true
    const window = this.document.defaultView
    if (window === null) throw new Error(text.detail.missingWindow)
    const signal = this.lifetime.signal
    this.document.addEventListener('visibilitychange', () => { this.synchronize() }, { signal })
    window.addEventListener('pagehide', () => { this.pageHidden = true; this.synchronize() }, { signal })
    window.addEventListener('pageshow', () => { this.pageHidden = false; this.synchronize() }, { signal })
    this.publish(this.state)
    this.synchronize()
  }
  /**
   * 向左读取一页历史。
   * @returns 本次读取完成后结算。
   */
  async loadHistory(): Promise<void> {
    const capturedData = this.state.data
    if (capturedData === null) return
    const oldest = capturedData.candles[0]
    if (!this.active || this.historyRequest !== undefined || this.state.historyExhausted
      || this.state.historyLimited || oldest === undefined) return
    if (oldest.openTime === 0) {
      this.update({ historyExhausted: true, historyError: null })
      return
    }
    const request = new AbortController()
    this.historyRequest = request
    this.update({ historyLoading: true, historyError: null })
    try {
      const response = await this.read(request, oldest.openTime - 1)
      if (!this.current(request)) return
      // 成功数据不会在当前控制器中清空；重载只替换为新的非空窗口。
      const currentData = this.state.data as MarketCandles
      const currentFirst = currentData.candles[0] as MarketCandle
      const capturedLast = capturedData.candles.at(-1) as MarketCandle
      if (currentFirst.openTime > capturedLast.openTime) {
        this.update({ historyLoading: false, historyError: text.detail.historyMoved })
        return
      }
      // 当前数据优先保留；较早页和在途期间裁下的连接柱只能填充剩余额度。
      const candles = merge(merge(response.candles, capturedData.candles), currentData.candles).slice(-this.maxCandles)
      this.capacity = Math.max(this.capacity, candles.length)
      this.update({ data: { ...currentData, candles }, mode: 'history',
        historyLoading: false, historyExhausted: response.candles.length === 0,
        historyLimited: candles.length >= this.maxCandles, historyError: null })
    } catch (error) {
      if (this.current(request)) {
        this.update({ historyLoading: false, historyError: error instanceof Error ? error.message : String(error) })
      }
    } finally {
      if (this.historyRequest === request) this.historyRequest = undefined
    }
  }
  /**
   * 重试最新窗口。
   * @returns 本次读取完成后结算。
   */
  async retry(): Promise<void> {
    if (!this.active || this.latestRequest !== undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
    const request = new AbortController()
    this.latestRequest = request
    this.update({ loading: true, error: null })
    try {
      const response = await this.read(request)
      if (!this.current(request)) return
      const previous = this.state.data?.candles ?? []
      const first = response.candles[0]
      const last = previous.at(-1)
      if (first === undefined && last !== undefined) {
        this.update({ loading: false, error: text.detail.emptyRefresh })
        return
      }
      const reloaded = first !== undefined && last !== undefined && first.openTime > last.openTime
      const initial = previous.length === 0 || reloaded
      if (reloaded) {
        this.capacity = Math.min(500, this.maxCandles)
        this.historyRequest?.abort()
        this.historyRequest = undefined
      }
      const candles = initial ? response.candles.slice(-this.capacity) : merge(previous, response.candles).slice(-this.capacity)
      const historyExhausted = this.state.historyExhausted && !reloaded && previous[0]?.openTime === candles[0]?.openTime
      this.update({ data: { ...response, candles },
        mode: initial ? 'initial' : 'latest', loading: false, error: null,
        historyExhausted, historyLimited: (!reloaded && this.state.historyLimited) || candles.length >= this.maxCandles,
        historyLoading: reloaded ? false : this.state.historyLoading,
        historyError: reloaded ? null : this.state.historyError, reloaded: reloaded || this.state.reloaded })
    } catch (error) {
      if (this.current(request)) this.update({ loading: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (this.latestRequest === request) {
        this.latestRequest = undefined
        this.timer = setTimeout(() => { void this.retry() }, this.intervalMs)
      }
    }
  }
  /** 取消所有请求和监听；延迟结果不发布。 */
  dispose(): void {
    this.lifetime.abort()
    this.active = false
    this.cancelRequests()
  }
}
