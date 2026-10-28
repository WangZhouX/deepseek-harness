/** 原生指标查询的单次真实数据装配；不持有页面或后台任务。 */
import type TradingMarket from '@deepseek-ai/dsh-host-market-binance'
import { previousPeriodStart } from './indicators/calendar.ts'
import { tradePageProgress } from './indicators/trade-pagination.ts'
import type { AggregateTradeRequest, CandleInterval, MarketAggregateTrade, MarketCandle, MarketCandles, MarketSource } from '@deepseek-ai/dsh-host-market-binance'
import type {
  IndicatorAnalyticsResources, IndicatorFrame, IndicatorInstance, IndicatorRuntimeConfig, IndicatorSource,
  IndicatorSupplementalFrame, IndicatorSupplementalSource, IndicatorTradeWindow,
} from './indicators/types.ts'

/** 查询基础窗口、预热和辅助数据的显式资源上限。 */
export interface IndicatorQueryDataConfig extends IndicatorRuntimeConfig {
  readonly inputCandles: number
  readonly analytics: IndicatorAnalyticsResources
}

const day = 86_400_000
const hour = 3_600_000
const pageSize = 500
const intervalOrder: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
const openingMinutes: Readonly<Partial<Record<CandleInterval, number>>> = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 }
const tradeKinds = new Set(['footprint', 'footprint-statistics', 'swing-volume-profile', 'tpo'])
const depthKinds = new Set(['large-orders', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions'])
const noHistoryKinds = new Set(['volume', 'futures-net-inflow', ...tradeKinds, ...depthKinds, 'spot-net-inflow', 'max-pain',
  'previous-levels', 'higher-candles', 'pivots', 'key-levels', 'mtf-macd', 'mtf-supertrend', 'multi-timeframe-structure'])
interface Requirement { readonly left: number; readonly warmup: number; readonly recursive: boolean }
interface Collection {
  readonly candles: readonly MarketCandle[]
  readonly status: IndicatorSource['status']
  readonly error: string | null
  readonly observedAt: number | null
}
type TradeInstance = Extract<IndicatorInstance, { kind: 'footprint' | 'footprint-statistics' | 'swing-volume-profile' | 'tpo' }>
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

function plan(market: MarketCandles, instances: readonly IndicatorInstance[], config: IndicatorQueryDataConfig) {
  const sources = new Map<CandleInterval, Requirement>()
  const first = market.candles.at(0)
  let historyCount = 0
  let historyLeft = Infinity
  if (first === undefined) return { sources, historyCount, historyLeft }
  const requireSource = (interval: CandleInterval, left: number, warmup: number, recursive: boolean) => {
    const old = sources.get(interval)
    sources.set(interval, { left: Math.min(old?.left ?? Infinity, left), warmup: Math.max(old?.warmup ?? 0, warmup),
      recursive: recursive || (old?.recursive ?? false) })
  }
  // 与网页采集器使用同一需求规则：可视轴之外只读取公式需要的真实预热或日锚。
  for (const instance of instances) {
    if (!instance.visible) continue
    if (instance.kind === 'multi-timeframe-structure') {
      const { period1, period2, period3, left, right } = instance.parameters
      for (const interval of [period1, period2, period3]) {
        requireSource(interval, first.openTime, Math.min(config.maxCandles, config.warmupCandles + left + right + 1), true)
      }
    } else if (instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend'
      || instance.kind === 'previous-levels' || instance.kind === 'higher-candles' || instance.kind === 'pivots' || instance.kind === 'key-levels') {
      const recursive = instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend'
      const interval = instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend' ? instance.parameters.timeframe : instance.parameters.period
      const order = intervalOrder.indexOf(interval) - intervalOrder.indexOf(market.interval)
      if (order >= 0 && !(order === 0 && (instance.kind === 'higher-candles' || recursive))) {
        const left = instance.kind === 'previous-levels' || instance.kind === 'pivots' || instance.kind === 'key-levels'
          ? previousPeriodStart(first.openTime, interval) : first.openTime
        requireSource(interval, left, recursive ? Math.min(config.warmupCandles, config.maxCandles) : 0, recursive)
      }
    }
    if (instance.kind === 'smt-divergence') {
      historyCount = Math.max(historyCount, instance.parameters.left + instance.parameters.right + instance.parameters.maxSeparation)
    } else if (instance.kind === 'opening-range') {
      const duration = openingMinutes[market.interval]
      if (duration !== undefined && instance.parameters.minutes % duration === 0) {
        historyLeft = Math.min(historyLeft, Math.floor(first.openTime / day) * day)
      }
    } else if (instance.kind === 'cvd-divergence' || instance.kind === 'vwap') {
      if (intervalOrder.indexOf(market.interval) <= intervalOrder.indexOf('1d')) {
        historyLeft = Math.min(historyLeft, Math.floor(first.openTime / day) * day)
        if (instance.kind === 'vwap') historyCount = Math.max(historyCount, config.warmupCandles)
      }
    } else if (!noHistoryKinds.has(instance.kind)) historyCount = Math.max(historyCount, config.warmupCandles)
  }
  const same = sources.get(market.interval)
  return { sources, historyCount: Math.max(historyCount, same?.warmup ?? 0), historyLeft: Math.min(historyLeft, same?.left ?? Infinity) }
}

function sourceError(source: MarketSource): string | null {
  return source.status === 'ready' ? null : source.error ?? `行情来源状态为${source.status}`
}

function merge(older: readonly MarketCandle[], newer: readonly MarketCandle[], maximum: number): readonly MarketCandle[] {
  return [...new Map([...older, ...newer].map(candle => [candle.openTime, candle])).values()]
    .sort((left, right) => left.openTime - right.openTime).slice(-maximum)
}

async function collect(
  read: (limit: number, endTime: number) => Promise<MarketCandles>, initial: readonly MarketCandle[],
  requirement: Requirement, firstVisible: number, endTime: number, maximum: number, signal: AbortSignal,
  initialObservedAt: number | null = null,
): Promise<Collection> {
  let candles = initial
  let observedAt = initialObservedAt
  try {
    while (candles.length < maximum) {
      const oldest = candles.at(0)?.openTime
      const warmup = candles.filter(candle => candle.closeTime < firstVisible).length
      if (oldest !== undefined && (oldest === 0 || oldest <= requirement.left && warmup >= requirement.warmup)) break
      const page = await read(Math.min(pageSize, maximum - candles.length), oldest === undefined ? endTime : oldest - 1)
      signal.throwIfAborted()
      observedAt = observedAt === null ? page.updatedAt : Math.min(observedAt, page.updatedAt)
      const failure = sourceError(page.source)
      if (failure !== null) return { candles, status: 'error', error: failure, observedAt }
      if (page.candles.length === 0) break
      if (oldest !== undefined && (page.candles[0] as MarketCandle).openTime >= oldest) throw new Error('K线分页没有向前推进')
      if (requirement.recursive && (page.candles.some((candle, index) => index > 0
        && (page.candles[index - 1] as MarketCandle).closeTime + 1 !== candle.openTime)
        || oldest !== undefined && page.candles.at(-1)?.closeTime !== oldest - 1)) throw new Error('递推来源K线存在时间缺口')
      candles = merge(page.candles, candles, maximum)
    }
    return { candles, status: 'ready', error: null, observedAt }
  } catch (error) {
    signal.throwIfAborted()
    return { candles, status: 'error', error: message(error), observedAt }
  }
}

async function supplemental<Data>(
  read: () => Promise<Data>, signal: AbortSignal, sourceOf?: (data: Data) => MarketSource,
): Promise<IndicatorSupplementalSource<Data>> {
  try {
    const data = await read()
    signal.throwIfAborted()
    if (sourceOf !== undefined) {
      // 参考合约仍携带行情元信息，失败后的旧响应不能升级为可用来源。
      const source = sourceOf(data)
      const failure = sourceError(source)
      if (failure !== null) return { status: source.status === 'disabled' ? 'unavailable' : 'error', data, error: failure, generation: 0 }
    }
    return { status: 'ready', data, error: null, generation: 0 }
  } catch (error) {
    signal.throwIfAborted()
    const unavailable = error instanceof Error && 'code' in error && ['disabled', 'not-found', 'unsupported'].includes(String(error.code))
    return { status: unavailable ? 'unavailable' : 'error', data: null, error: message(error), generation: 0 }
  }
}

function unavailable<Data>(error: string): IndicatorSupplementalSource<Data> {
  return { status: 'unavailable', data: null, error, generation: 0 }
}

function settledValue<Data>(result: PromiseSettledResult<Data>): Data {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

async function drain<Data>(jobs: readonly Promise<Data>[], signal: AbortSignal): Promise<Data[]> {
  const results = await Promise.allSettled(jobs)
  signal.throwIfAborted()
  return results.map(settledValue)
}

async function candleWindow<Data extends { readonly candles: readonly MarketCandle[] }>(
  count: number, endTime: number, read: (limit: number, endTime: number) => Promise<Data>, signal: AbortSignal,
  sourceOf?: (data: Data) => MarketSource,
): Promise<Data> {
  const latest = await read(Math.min(pageSize, count), endTime)
  signal.throwIfAborted()
  if (sourceOf !== undefined && sourceError(sourceOf(latest)) !== null) return latest
  let candles = latest.candles
  while (candles.length !== 0 && candles.length < count && (candles[0] as MarketCandle).openTime > 0) {
    const oldest = (candles[0] as MarketCandle).openTime
    const page = await read(Math.min(pageSize, count - candles.length), oldest - 1)
    signal.throwIfAborted()
    if (sourceOf !== undefined) {
      const failure = sourceError(sourceOf(page))
      if (failure !== null) throw new Error(failure)
    }
    if (page.candles.length === 0) break
    if ((page.candles[0] as MarketCandle).openTime >= oldest) throw new Error('K线分页没有向前推进')
    candles = merge(page.candles, candles, count)
  }
  return { ...latest, candles }
}

async function readTrades(
  market: TradingMarket, base: MarketCandles, from: number, to: number, resources: IndicatorAnalyticsResources, signal: AbortSignal,
): Promise<IndicatorTradeWindow> {
  const trades = new Map<MarketAggregateTrade['id'], MarketAggregateTrade>()
  let coveredTo = from - 1
  let cursor: MarketAggregateTrade['id'] | undefined
  let lastTime: number | undefined
  let pages = 0
  let limited = false
  while (coveredTo < to) {
    if (pages >= resources.maxTradePages || trades.size >= resources.maxTrades) { limited = true; break }
    const startTime = Math.max(from, coveredTo + 1)
    const endTime = Math.min(to, startTime + hour - 1)
    const query: AggregateTradeRequest = cursor === undefined ? { product: 'usdm', symbol: base.symbol, startTime, endTime }
      : { product: 'usdm', symbol: base.symbol, fromId: cursor }
    const page = await market.aggregateTrades(query, signal)
    signal.throwIfAborted()
    pages += 1
    const last = page.trades.at(-1)
    if (last !== undefined && cursor !== undefined && last.id < cursor) throw new Error('成交分页没有向前推进')
    if (page.trades[0] !== undefined && lastTime !== undefined && page.trades[0].time < lastTime) throw new Error('成交分页时间倒退')
    if (last !== undefined) lastTime = last.time
    for (const trade of page.trades) {
      if (trade.time < from || trade.time > to) continue
      if (trades.size === resources.maxTrades) { limited = true; break }
      trades.set(trade.id, trade)
    }
    if (limited) { coveredTo = Math.max(coveredTo, (Array.from(trades.values()).at(-1) as MarketAggregateTrade).time - 1); break }
    const progress = tradePageProgress(page.trades, cursor, endTime, to, coveredTo)
    coveredTo = progress.coveredTo
    cursor = progress.cursor
  }
  return { product: 'usdm', symbol: base.symbol, baseAsset: base.contract.baseAsset, quoteAsset: base.contract.quoteAsset,
    trades: [...trades.values()], requestedFrom: from, requestedTo: to, coveredFrom: from, coveredTo,
    complete: coveredTo >= to && !limited, limited }
}

async function loadSupplemental(
  market: TradingMarket, base: MarketCandles, instances: readonly IndicatorInstance[],
  config: IndicatorQueryDataConfig, signal: AbortSignal,
): Promise<IndicatorSupplementalFrame> {
  const frame: { -readonly [Key in keyof IndicatorSupplementalFrame]: IndicatorSupplementalFrame[Key] } = {}
  const jobs: Promise<void>[] = []
  const selectedTrades = instances.filter((instance): instance is TradeInstance => tradeKinds.has(instance.kind))
  if (selectedTrades.length !== 0) {
    const bars = Math.max(...selectedTrades.map(instance => instance.parameters.bars))
    const closed = base.candles.filter(candle => candle.closeTime < base.updatedAt).slice(-bars)
    const first = closed.at(0)
    const last = closed.at(-1)
    if (first === undefined || last === undefined) frame.trades = unavailable('没有已收盘的真实成交窗口')
    else if (first.openTime < base.updatedAt - 48 * hour) frame.trades = unavailable('成交窗口超过公开48小时历史范围')
    else if (last.closeTime - first.openTime + 1 > config.analytics.maxTradeWindowMs) frame.trades = unavailable('成交窗口超过采集资源上限')
    else jobs.push(supplemental(() => readTrades(market, base, first.openTime, last.closeTime, config.analytics, signal), signal)
      .then((source) => { frame.trades = source }))
  }
  if (instances.some(instance => depthKinds.has(instance.kind))) jobs.push(supplemental(() => market.depth({ product: 'usdm', symbol: base.symbol }, signal), signal)
    .then((source) => { frame.depth = source }))
  const last = base.candles.at(-1)
  if (instances.some(instance => instance.kind === 'spot-net-inflow')) {
    if (last === undefined) frame.spot = unavailable('没有真实现货对齐窗口')
    else jobs.push(supplemental(() => candleWindow(base.candles.length, last.closeTime, (limit, endTime) => market.spotCandles({
      symbol: base.symbol, interval: base.interval, limit, endTime }, signal), signal), signal).then((source) => { frame.spot = source }))
  }
  const option = instances.find(instance => instance.kind === 'max-pain')
  if (option !== undefined) {
    const underlying = base.contract.baseAsset
    if (underlying !== 'BTC' && underlying !== 'ETH') frame.options = unavailable('期权只支持BTC或ETH真实标的')
    else jobs.push(supplemental(() => market.optionChain({ underlying, expiryRank: option.parameters.expiryRank }, signal), signal)
      .then((source) => { frame.options = source }))
  }
  const peer = instances.find(instance => instance.kind === 'smt-divergence')
  if (peer !== undefined) {
    if (last === undefined) frame.reference = unavailable('没有真实参考合约对齐窗口')
    else jobs.push(supplemental(() => candleWindow(Math.min(config.maxCandles, base.candles.length + peer.parameters.left
      + peer.parameters.right + peer.parameters.maxSeparation), last.closeTime, (limit, endTime) => market.candles({
      product: 'usdm', symbol: peer.parameters.peerSymbol, interval: base.interval, limit, endTime }, signal), signal, data => data.source), signal, data => data.source)
      .then((source) => { frame.reference = source }))
  }
  await drain(jobs, signal)
  return frame
}

/**
 * 直接读取共享行情服务，装配一次独立指标计算的完整真实输入；取消后等待全部已启动读取结束再拒绝。
 * @param market - 共享公开行情服务。
 * @param request - 完整美元本位代码、原生周期及收盘筛选。
 * @param instances - 已校验的指标实例。
 * @param config - 查询窗口和采集资源上限。
 * @param signal - 本次查询的取消信号。
 * @returns 保留失败状态、真实单位和实际覆盖范围的计算输入。
 */
export async function loadIndicatorQueryFrame(
  market: TradingMarket, request: { symbol: string; interval: CandleInterval; closedOnly: boolean },
  instances: readonly IndicatorInstance[], config: IndicatorQueryDataConfig, signal: AbortSignal,
): Promise<IndicatorFrame> {
  signal.throwIfAborted()
  const input = Math.min(config.inputCandles, config.maxCandles)
  const latest = await market.candles({ product: 'usdm', symbol: request.symbol, interval: request.interval, limit: Math.min(pageSize, input) }, signal)
  signal.throwIfAborted()
  let visible = latest.candles
  if (visible.length !== 0 && sourceError(latest.source) === null) {
    const window = await collect((limit, endTime) => market.candles({ product: 'usdm', symbol: request.symbol, interval: request.interval, limit, endTime }, signal),
      visible, { left: Infinity, warmup: input, recursive: false }, Infinity,
      latest.candles.at(0)?.openTime ?? 0, input, signal, latest.updatedAt)
    visible = window.candles
    if (window.status === 'error') return { market: { ...latest, candles: request.closedOnly ? visible.filter(candle => candle.closeTime < latest.updatedAt) : visible,
      source: { ...latest.source, status: 'error', error: window.error } }, history: [], historyStatus: 'error', historyError: window.error,
    sources: [], now: latest.updatedAt, generation: 0 }
  }
  if (request.closedOnly) visible = visible.filter(candle => candle.closeTime < latest.updatedAt)
  const base: MarketCandles = { ...latest, candles: visible }
  const selected = instances.filter(instance => instance.visible)
  const requirements = plan(base, selected, config)
  const first = visible.at(0)
  const last = visible.at(-1)
  const historyMaximum = config.maxCandles - visible.length
  const historyJob: Promise<Collection> = first === undefined || requirements.historyCount === 0 && requirements.historyLeft === Infinity
    ? Promise.resolve({ candles: [], status: 'ready', error: null, observedAt: null })
    : collect((limit, endTime) => market.candles({ product: 'usdm', symbol: base.symbol, interval: base.interval, limit, endTime }, signal), [],
      { left: requirements.historyLeft, warmup: Math.min(historyMaximum, requirements.historyCount), recursive: false },
      first.openTime, first.openTime - 1, historyMaximum, signal)
  const sourceJobs = [...requirements.sources].filter(([interval]) => interval !== base.interval)
    .map(async ([interval, requirement]): Promise<IndicatorSource> => {
      const { observedAt, ...result } = await collect((limit, endTime) => market.candles({
        product: 'usdm', symbol: base.symbol, interval, limit, endTime }, signal), [],
      requirement, first?.openTime ?? Infinity, last?.closeTime ?? latest.updatedAt, config.maxCandles, signal)
      return { interval, ...result, generation: 0, ...(observedAt === null ? {} : { observedAt }) }
    })
  const [historyResult, sourcesResult, supplementalResult] = await Promise.allSettled([
    historyJob, drain(sourceJobs, signal), loadSupplemental(market, base, selected, config, signal),
  ])
  signal.throwIfAborted()
  const history = settledValue(historyResult)
  const sources = settledValue(sourcesResult)
  const supplementalFrame = settledValue(supplementalResult)
  if (requirements.sources.has(base.interval)) {
    sources.push({ interval: base.interval, candles: merge(history.candles, visible, config.maxCandles),
      status: history.status, error: history.error, generation: 0, observedAt: base.updatedAt })
  }
  return { market: base, history: history.candles, historyStatus: history.status, historyError: history.error, sources,
    now: base.updatedAt, generation: 0, ...(Object.keys(supplementalFrame).length === 0 ? {} : { supplemental: supplementalFrame }) }
}
