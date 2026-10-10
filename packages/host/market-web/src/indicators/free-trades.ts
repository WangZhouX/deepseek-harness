/** 真实聚合成交的足迹、统计、波段成交分布和UTC桶访问；不按OHLC虚构成交。 */
import type { MarketAggregateTrade, MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { discoverPivots } from './newfeatured-pivots.ts'
import type {
  IndicatorFrame, IndicatorHeatCell, IndicatorInstance, IndicatorProfileLevel, IndicatorResult,
  IndicatorRuntimeConfig, IndicatorSeries, IndicatorSupplementalSource, IndicatorSummary, IndicatorTradeWindow,
} from './types.ts'

type TradeInstance = Extract<IndicatorInstance, { kind: 'footprint' | 'footprint-statistics' | 'swing-volume-profile' | 'tpo' }>
interface PriceGrid { readonly lower: number; readonly upper: number; readonly bins: number; readonly width: number }
interface Amounts { buy: number; sell: number }
interface CoveredBar { readonly candle: MarketCandle; readonly trades: readonly MarketAggregateTrade[] }
const minute = 60_000
const day = 1_440 * minute

function base(instance: TradeInstance, frame: IndicatorFrame): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: instance.kind === 'footprint-statistics' ? 'pane' : 'overlay',
    status: 'ready', reason: null, series: [], regions: [], candles: [], directions: [], anchorTime: null,
    unit: instance.kind === 'footprint-statistics' ? frame.market.contract.baseAsset : frame.market.contract.quoteAsset }
}

/** 完整价区间固定后采用左闭右开档，最后一档含最大价；同价成交保留一档真实价格。 */
function grid(trades: readonly MarketAggregateTrade[], bins: number): PriceGrid | null {
  if (trades.length === 0) return null
  let lower = Infinity
  let upper = -Infinity
  for (const trade of trades) { lower = Math.min(lower, trade.price); upper = Math.max(upper, trade.price) }
  return { lower, upper, bins: lower === upper ? 1 : bins, width: (upper - lower) / bins }
}
function bucket(price: number, prices: PriceGrid): number {
  return prices.width === 0 ? 0 : Math.min(prices.bins - 1, Math.floor((price - prices.lower) / prices.width))
}
function edges(index: number, prices: PriceGrid): { lower: number; upper: number } {
  return { lower: prices.lower + index * prices.width,
    upper: index === prices.bins - 1 ? prices.upper : prices.lower + (index + 1) * prices.width }
}
function unrepresentable(prices: PriceGrid | null): boolean {
  return prices !== null && prices.lower !== prices.upper && prices.width === 0
}
function midpoint(level: IndicatorProfileLevel): number { return level.lower + (level.upper - level.lower) / 2 }
function quantities(trades: readonly MarketAggregateTrade[], prices: PriceGrid): ReadonlyMap<number, Amounts> {
  const values = new Map<number, Amounts>()
  for (const trade of trades) {
    const index = bucket(trade.price, prices)
    const amounts = values.get(index) ?? { buy: 0, sell: 0 }
    if (trade.buyerMaker) amounts.sell += trade.quantity
    else amounts.buy += trade.quantity
    values.set(index, amounts)
  }
  return values
}
function volumeLevels(trades: readonly MarketAggregateTrade[], prices: PriceGrid | null): readonly IndicatorProfileLevel[] {
  return prices === null ? [] : [...quantities(trades, prices)].sort(([left], [right]) => left - right)
    .map(([index, amounts]) => ({ ...edges(index, prices), ...amounts, value: amounts.buy + amounts.sell,
      colorIndex: amounts.buy >= amounts.sell ? 0 : 1 }))
}
function totals(trades: readonly MarketAggregateTrade[], observedAt: number, unit: string): readonly IndicatorSummary[] {
  const buy = trades.filter(trade => !trade.buyerMaker).reduce((sum, trade) => sum + trade.quantity, 0)
  const sell = trades.filter(trade => trade.buyerMaker).reduce((sum, trade) => sum + trade.quantity, 0)
  return [{ key: 'buy-volume', value: buy, observedAt, unit }, { key: 'sell-volume', value: sell, observedAt, unit },
    { key: 'delta', value: buy - sell, observedAt, unit }]
}
function sourceState(result: IndicatorResult, source: IndicatorSupplementalSource<IndicatorTradeWindow>): IndicatorResult {
  if (source.status === 'ready') return result
  return { ...result, status: source.status,
    reason: source.status === 'loading' ? 'source-pending' : source.status === 'error' ? 'source-error' : 'resource-limit' }
}

function footprintResult(result: IndicatorResult, bars: readonly CoveredBar[], bins: number,
  maxCells: number, unit: string): IndicatorResult {
  const allTrades = bars.flatMap(bar => bar.trades)
  const cells: IndicatorHeatCell[] = []
  for (const { candle, trades } of bars) {
    // 每根足迹的档边界仅由该根闭合成交确定，之后的新极值不能重分历史。
    const prices = grid(trades, bins)
    if (prices === null) continue
    if (unrepresentable(prices)) return { ...result, status: 'unavailable', reason: 'resource-limit' }
    for (const [index, amounts] of [...quantities(trades, prices)].sort(([left], [right]) => left - right)) {
      cells.push({ from: candle.openTime, to: candle.closeTime + 1, ...edges(index, prices), ...amounts,
        value: amounts.buy + amounts.sell, colorIndex: amounts.buy >= amounts.sell ? 0 : 1, confirmedAt: candle.closeTime + 1 })
    }
  }
  if (cells.length > maxCells) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const observedAt = (bars[bars.length - 1] as CoveredBar).candle.closeTime + 1
  return { ...result, heatmap: { mode: 'footprint', unit, cells }, summaries: totals(allTrades, observedAt, unit) }
}

function statisticsResult(result: IndicatorResult, bars: readonly CoveredBar[], unit: string): IndicatorResult {
  const keys = ['buy-volume', 'sell-volume', 'delta'] as const
  const summaries = bars.map(({ candle, trades }) => ({ candle, totals: totals(trades, candle.closeTime + 1, unit) }))
  const series: readonly IndicatorSeries[] = keys.map((key, index) => ({ key, type: 'histogram', colorIndex: index,
    ...(key === 'delta' ? { negativeColorIndex: 1 } : {}),
    points: summaries.map(({ candle, totals }) => ({ openTime: candle.openTime, value: (totals[index] as IndicatorSummary).value,
      confirmedAt: candle.closeTime + 1 })) }))
  return { ...result, series, summaries: summaries.flatMap(row => row.totals).slice(-3) }
}

/** 最大总量档并列时保留最低价档，POC只表达当前观察窗口的分布。 */
function poc(levels: readonly IndicatorProfileLevel[]): IndicatorProfileLevel | null {
  return levels.reduce<IndicatorProfileLevel | null>((largest, level) =>
    largest === null || level.value > largest.value ? level : largest, null)
}

/** UTC自然日内的固定时间桶；最后一个桶可在午夜截断。 */
function session(time: number, duration: number): number {
  const start = Math.floor(time / day) * day
  return start + Math.floor((time - start) / duration) * duration
}

function tpoResult(result: IndicatorResult, bars: readonly CoveredBar[], bins: number,
  duration: number, maxCells: number): IndicatorResult {
  const trades = bars.flatMap(bar => bar.trades)
  const prices = grid(trades, bins)
  if (unrepresentable(prices)) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const visits = new Map<number, Set<number>>()
  if (prices !== null) for (const trade of trades) {
    const index = bucket(trade.price, prices)
    const times = visits.get(index) ?? new Set<number>()
    times.add(session(trade.time, duration))
    visits.set(index, times)
  }
  // TPO不表达买卖量，buy和sell固定0；value仅为已覆盖窗口内的不同UTC桶访问数。
  const levels = prices === null ? [] : [...visits].sort(([left], [right]) => left - right)
    .map(([index, times]) => ({ ...edges(index, prices), buy: 0, sell: 0, value: times.size, colorIndex: 0 }))
  if (levels.length > maxCells) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const first = (bars[0] as CoveredBar).candle
  const end = (bars[bars.length - 1] as CoveredBar).candle.closeTime + 1
  const largest = poc(levels)
  const summaries: IndicatorSummary[] = [{ key: 'tpo-count', value: levels.reduce((sum, level) => sum + level.value, 0), unit: null, observedAt: end }]
  if (largest !== null) summaries.push({ key: 'poc', value: midpoint(largest), unit: result.unit, observedAt: end })
  return { ...result, profile: { kind: 'tpo', from: first.openTime, to: end, observedAt: end, unit: null, levels }, summaries }
}

function swingResult(result: IndicatorResult, instance: Extract<TradeInstance, { kind: 'swing-volume-profile' }>,
  selected: readonly MarketCandle[], covered: readonly CoveredBar[], cutoff: number, maxCells: number, unit: string): IndicatorResult {
  let start = 0
  for (let index = 1; index < selected.length; index++) {
    if ((selected[index - 1] as MarketCandle).closeTime + 1 !== (selected[index] as MarketCandle).openTime) start = index
  }
  const continuous = selected.slice(start)
  const pivots = discoverPivots(continuous, instance.parameters.left, instance.parameters.right, cutoff)
  const anchor = pivots.at(-1)
  if (anchor === undefined) return { ...result, status: 'warming', reason: 'swing-anchor-incomplete' }
  const candles = continuous.filter(candle => candle.openTime >= anchor.openTime)
  const trades = covered.filter(bar => bar.candle.openTime >= anchor.openTime).flatMap(bar => bar.trades)
  const prices = grid(trades, instance.parameters.bins)
  if (unrepresentable(prices)) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const levels = volumeLevels(trades, prices)
  if (levels.length > maxCells) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const largest = poc(levels)
  const end = (candles[candles.length - 1] as MarketCandle).closeTime + 1
  const average = candles.reduce((sum, candle) => sum + candle.close, 0) / candles.length
  const center = (candles.length - 1) / 2
  const variance = candles.reduce((sum, _candle, index) => sum + (index - center) ** 2, 0)
  const slope = candles.reduce((sum, candle, index) => sum + (index - center) * (candle.close - average), 0) / variance
  const series: IndicatorSeries[] = [{ key: 'regression', type: 'line', colorIndex: 0,
    points: candles.map((candle, index) => ({ openTime: candle.openTime, value: average + slope * (index - center), confirmedAt: end })) }]
  const summaries = [...totals(trades, end, unit)]
  if (largest !== null) {
    const price = midpoint(largest)
    series.push({ key: 'poc', type: 'line', colorIndex: 2,
      points: candles.map(candle => ({ openTime: candle.openTime, value: price, confirmedAt: end })) })
    summaries.push({ key: 'poc', value: price, unit: result.unit, observedAt: end })
  }
  return { ...result, anchorTime: anchor.openTime, series,
    profile: { kind: 'volume', from: anchor.openTime, to: end, observedAt: end, unit,
      levels: levels.map(level => level === largest ? { ...level, colorIndex: 2 } : level) }, summaries }
}

/** 合法有限输入也可能在加总和回归中溢出；拒绝整项，不能把NaN或Infinity当作行情发布。 */
function finite(result: IndicatorResult): boolean {
  return result.series.every(series => series.points.every(point => Number.isFinite(point.value)))
    && (result.heatmap === undefined || result.heatmap.cells.every(cell =>
      [cell.lower, cell.upper, cell.buy, cell.sell, cell.value].every(Number.isFinite)))
    && (result.profile === undefined || result.profile.levels.every(level =>
      [level.lower, level.upper, level.buy, level.sell, level.value].every(Number.isFinite)))
    && (result.summaries === undefined || result.summaries.every(summary => Number.isFinite(summary.value)))
}

/**
 * 基于真实成交计算足迹与分布；各根必须完整覆盖，分页截断时仅保留完整根并标明缺失。
 * @param instance - 四项已校验指标之一，其他种类返回null。
 * @param frame - 同合约真实聚合成交与基础轴；四个覆盖时间均为包含端点的毫秒。
 * @param config - Host显式成交、时间窗口和图形单元上限，缺少analytics时不可用。
 * @returns 原单位统计及有界图形；回归与POC是当前已知窗口回顾，所有点保留最终可知时刻。
 */
export function calculateFreeTrades(instance: IndicatorInstance, frame: IndicatorFrame,
  config: IndicatorRuntimeConfig): IndicatorResult | null {
  if (instance.kind !== 'footprint' && instance.kind !== 'footprint-statistics'
    && instance.kind !== 'swing-volume-profile' && instance.kind !== 'tpo') return null
  const result = base(instance, frame)
  if (frame.market.product !== 'usdm') return { ...result, status: 'unavailable', reason: 'unsupported-product' }
  const limits = config.analytics
  if (limits === undefined || instance.parameters.bars > config.maxCandles) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  const last = frame.market.candles.at(-1)
  const clockCutoff = Math.min(frame.now, last === undefined ? frame.now : last.closeTime + 1)
  // 辅助数据到达不能让旧forming主柱价格变成最终值；摆动和回归必须等主快照已跨过收盘。
  const cutoff = instance.kind === 'swing-volume-profile' ? Math.min(clockCutoff, frame.market.updatedAt) : clockCutoff
  const selected = frame.market.candles.filter(candle => candle.closeTime + 1 <= cutoff).slice(-instance.parameters.bars)
  if (selected.length === 0) return { ...result, status: 'warming', reason: 'not-enough-data' }
  const source = frame.supplemental?.trades
  if (source === undefined) return { ...result, status: 'loading', reason: 'source-pending' }
  const data = source.data
  if (data === null) return sourceState({ ...result, status: 'loading', reason: 'source-pending' }, source)
  if (data.trades.length > limits.maxTrades || data.requestedTo - data.requestedFrom + 1 > limits.maxTradeWindowMs) {
    return { ...result, status: 'unavailable', reason: 'resource-limit' }
  }
  const covered = selected.filter(candle => data.coveredFrom <= candle.openTime && data.coveredTo >= candle.closeTime)
    .map(candle => ({ candle, trades: data.trades.filter(trade => trade.time >= candle.openTime && trade.time <= candle.closeTime) }))
  if (covered.length === 0) return sourceState({ ...result, status: 'warming', reason: 'trade-coverage-incomplete' }, source)
  const incomplete = covered.length !== selected.length || !data.complete || data.limited
  const initial = incomplete ? { ...result, status: 'warming' as const, reason: 'trade-coverage-incomplete' as const }
    : selected.length < instance.parameters.bars ? { ...result, status: 'warming' as const, reason: 'not-enough-data' as const } : result
  let calculated: IndicatorResult
  switch (instance.kind) {
    case 'footprint': calculated = footprintResult(initial, covered, instance.parameters.bins, limits.maxCells, data.baseAsset); break
    case 'footprint-statistics': calculated = statisticsResult(initial, covered, data.baseAsset); break
    case 'tpo': calculated = tpoResult(initial, covered, instance.parameters.bins, instance.parameters.sessionMinutes * minute, limits.maxCells); break
    case 'swing-volume-profile': calculated = swingResult(initial, instance, selected, covered, cutoff, limits.maxCells, data.baseAsset); break
    /* v8 ignore next 2 -- 四项封闭联合已穷尽，类型正确的调用无法进入此分支。 */
    default: return assertNever(instance)
  }
  if (!finite(calculated)) return { ...result, status: 'unavailable', reason: 'resource-limit' }
  return calculated.reason === 'resource-limit' ? calculated : sourceState(calculated, source)
}
