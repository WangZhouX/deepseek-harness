/** 普通美元本位盘口的真实数量分布、采样热图与大额挂单差。 */
import type { MarketDepthHistory, MarketDepthLevel, MarketDepthSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorFrame, IndicatorHeatCell, IndicatorInstance, IndicatorPoint, IndicatorProfileLevel, IndicatorResult, IndicatorRuntimeConfig, IndicatorSummary } from './types.ts'

type BookInstance = Extract<IndicatorInstance, { kind: 'large-orders' | 'orderbook-profile' | 'liquidity-heatmap' | 'limit-order-heatmap' | 'large-order-net-positions' }>
type RangeInstance = Extract<BookInstance, { kind: 'orderbook-profile' | 'liquidity-heatmap' | 'limit-order-heatmap' }>
interface PriceRange { readonly lower: number; readonly upper: number }
interface BookTotals { readonly buy: number; readonly sell: number }

function empty(instance: BookInstance, frame: IndicatorFrame, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: instance.kind === 'large-order-net-positions' ? 'pane' : 'overlay',
    status, reason, series: [], regions: [], candles: [], directions: [], anchorTime: null,
    unit: frame.market.contract.quoteAsset }
}

function priceRange(snapshot: MarketDepthSnapshot, percent: number): PriceRange | null {
  const bid = snapshot.bids[0]
  const ask = snapshot.asks[0]
  if (bid === undefined || ask === undefined) return null
  const middle = bid.price + (ask.price - bid.price) / 2
  const spread = middle * percent / 100
  return { lower: middle - spread, upper: middle + spread }
}

function inside(level: MarketDepthLevel, range: PriceRange): boolean {
  return level.price >= range.lower && level.price <= range.upper
}

function largeTotals(snapshot: MarketDepthSnapshot, threshold: number, range?: PriceRange): BookTotals {
  const sum = (levels: readonly MarketDepthLevel[]): number => levels.reduce((total, level) =>
    (!range || inside(level, range)) && level.price * level.quantity >= threshold ? total + level.price * level.quantity : total, 0)
  return { buy: sum(snapshot.bids), sell: sum(snapshot.asks) }
}

function summaries(totals: BookTotals, snapshot: MarketDepthSnapshot): readonly IndicatorSummary[] {
  return [
    { key: 'bid-notional', value: totals.buy, unit: snapshot.quoteAsset, observedAt: snapshot.observedAt },
    { key: 'ask-notional', value: totals.sell, unit: snapshot.quoteAsset, observedAt: snapshot.observedAt },
    { key: 'book-imbalance', value: totals.buy - totals.sell, unit: snapshot.quoteAsset, observedAt: snapshot.observedAt },
  ]
}

function binned(snapshot: MarketDepthSnapshot, range: PriceRange, bins: number): readonly IndicatorProfileLevel[] {
  const width = (range.upper - range.lower) / bins
  const rows = Array.from({ length: bins }, (_, index) => ({ lower: range.lower + index * width,
    upper: range.lower + (index + 1) * width, buy: 0, sell: 0 }))
  const add = (levels: readonly MarketDepthLevel[], side: 'buy' | 'sell'): void => {
    for (const level of levels) {
      if (!inside(level, range) || level.quantity === 0) continue
      const index = Math.min(bins - 1, Math.floor((level.price - range.lower) / width))
      const row = rows[index] as (typeof rows)[number]
      row[side] += level.quantity
    }
  }
  add(snapshot.bids, 'buy')
  add(snapshot.asks, 'sell')
  return rows.filter(row => row.buy > 0 || row.sell > 0).map(row => ({ ...row, value: row.buy + row.sell,
    colorIndex: row.buy >= row.sell ? 0 : 1 }))
}

function largeOrders(instance: Extract<BookInstance, { kind: 'large-orders' }>, frame: IndicatorFrame, history: MarketDepthHistory, latest: MarketDepthSnapshot): IndicatorResult {
  const levels: IndicatorProfileLevel[] = []
  for (const [side, entries] of [['buy', latest.bids], ['sell', latest.asks]] as const) {
    for (const level of entries) {
      if (level.price * level.quantity < instance.parameters.threshold) continue
      levels.push({ lower: level.price, upper: level.price, value: level.quantity,
        buy: side === 'buy' ? level.quantity : 0, sell: side === 'sell' ? level.quantity : 0, colorIndex: side === 'buy' ? 0 : 1 })
    }
  }
  return { ...empty(instance, frame, 'ready', null), anchorTime: history.startedAt,
    profile: { kind: 'book', from: latest.observedAt, to: frame.now, observedAt: latest.observedAt, unit: latest.baseAsset, levels },
    summaries: summaries(largeTotals(latest, instance.parameters.threshold), latest) }
}

function distribution(
  instance: RangeInstance, frame: IndicatorFrame, history: MarketDepthHistory,
  samples: readonly MarketDepthSnapshot[], latest: MarketDepthSnapshot, maximum: number,
): IndicatorResult {
  const range = priceRange(latest, instance.parameters.rangePercent)
  if (range === null) return empty(instance, frame, 'warming', 'not-enough-data')
  if (!Number.isFinite(range.upper) || range.upper <= range.lower) return empty(instance, frame, 'unavailable', 'resource-limit')
  if ((range.upper - range.lower) / instance.parameters.bins === 0) return empty(instance, frame, 'unavailable', 'resource-limit')
  const result = { ...empty(instance, frame, 'ready', null), anchorTime: history.startedAt }
  if (instance.kind === 'orderbook-profile') {
    return { ...result, profile: { kind: 'book', from: latest.observedAt, to: frame.now,
      observedAt: latest.observedAt, unit: latest.baseAsset, levels: binned(latest, range, instance.parameters.bins) } }
  }
  const selected = instance.kind === 'liquidity-heatmap' ? samples : [latest]
  const cells: IndicatorHeatCell[] = []
  for (const [index, snapshot] of selected.entries()) {
    const next = selected[index + 1]
    const to = Math.min(next?.observedAt ?? frame.now, snapshot.observedAt + history.sampleIntervalMs, frame.now)
    for (const level of binned(snapshot, range, instance.parameters.bins)) {
      cells.push({ ...level, from: snapshot.observedAt, to, confirmedAt: snapshot.observedAt })
      if (cells.length > maximum) return empty(instance, frame, 'unavailable', 'resource-limit')
    }
  }
  const short = instance.kind === 'liquidity-heatmap' && selected.length === 1
  return { ...result, status: short ? 'warming' : 'ready', reason: short ? 'sampling-history-short' : null,
    heatmap: { mode: instance.kind === 'liquidity-heatmap' ? 'liquidity' : 'depth', unit: latest.baseAsset, cells } }
}

function difference(instance: Extract<BookInstance, { kind: 'large-order-net-positions' }>, frame: IndicatorFrame, history: MarketDepthHistory, samples: readonly MarketDepthSnapshot[]): IndicatorResult {
  const rows = new Map<number, { readonly totals: BookTotals; readonly observedAt: number }>()
  for (const snapshot of samples) {
    const candle = frame.market.candles.find(bar => bar.openTime <= snapshot.observedAt && bar.closeTime >= snapshot.observedAt)
    const range = priceRange(snapshot, instance.parameters.rangePercent)
    if (candle === undefined || range === null) continue
    rows.set(candle.openTime, { totals: largeTotals(snapshot, instance.parameters.threshold, range), observedAt: snapshot.observedAt })
  }
  const points = (side: 'buy' | 'sell' | 'delta'): readonly IndicatorPoint[] => [...rows].map(([openTime, row]) => ({ openTime,
    value: side === 'delta' ? row.totals.buy - row.totals.sell : row.totals[side], confirmedAt: row.observedAt }))
  return { ...empty(instance, frame, rows.size === 0 ? 'warming' : 'ready', rows.size === 0 ? 'not-enough-data' : null),
    anchorTime: history.startedAt, series: [
      { key: 'bid-notional', type: 'line', colorIndex: 0, points: points('buy') },
      { key: 'ask-notional', type: 'line', colorIndex: 1, points: points('sell') },
      { key: 'book-imbalance', type: 'histogram', colorIndex: 2, points: points('delta') },
    ] }
}

function finiteAndBounded(result: IndicatorResult, maximum: number): boolean {
  const cells = result.heatmap?.cells ?? []
  const levels = result.profile?.levels ?? []
  const points = result.series.flatMap(series => series.points)
  return cells.length + levels.length + points.length <= maximum
    && [...cells, ...levels].every(row => [row.lower, row.upper, row.buy, row.sell, row.value].every(Number.isFinite))
    && points.every(point => Number.isFinite(point.value))
    && (result.summaries ?? []).every(summary => Number.isFinite(summary.value))
}

/**
 * 使用真实盘口样本计算挂单分布和挂单差，其他指标交由其公式处理。
 * @param instance - 已验证的盘口指标参数。
 * @param frame - 当前完整合约及独立盘口采样来源。
 * @param config - 显式热图与曲线单元上限。
 * @returns 盘口计算结果；非本模块指标返回 null。
 */
export function calculateFreeBook(
  instance: IndicatorInstance, frame: IndicatorFrame, config: IndicatorRuntimeConfig,
): IndicatorResult | null {
  switch (instance.kind) {
    case 'large-orders': case 'orderbook-profile': case 'liquidity-heatmap': case 'limit-order-heatmap': case 'large-order-net-positions': break
    default: return null
  }
  if (frame.market.product !== 'usdm') return empty(instance, frame, 'unavailable', 'unsupported-product')
  if (config.analytics === undefined) return empty(instance, frame, 'unavailable', 'resource-limit')
  const source = frame.supplemental?.depth
  if (source === undefined || source.status === 'loading') return empty(instance, frame, 'loading', 'source-pending')
  if (source.status === 'error' || source.status === 'unavailable') return empty(instance, frame, source.status, 'source-error')
  const history = source.data
  if (history === null) return empty(instance, frame, 'warming', 'not-enough-data')
  if (history.symbol !== frame.market.symbol || history.baseAsset !== frame.market.contract.baseAsset
    || history.quoteAsset !== frame.market.contract.quoteAsset) {
    return empty(instance, frame, 'unavailable', 'source-error')
  }
  const samples = history.snapshots.filter(snapshot => snapshot.observedAt <= frame.now)
    .sort((left, right) => left.observedAt - right.observedAt)
  const latest = samples.at(-1)
  if (latest === undefined || frame.market.candles.length === 0) return empty(instance, frame, 'warming', 'not-enough-data')
  const result = instance.kind === 'large-orders' ? largeOrders(instance, frame, history, latest)
    : instance.kind === 'large-order-net-positions' ? difference(instance, frame, history, samples)
      : distribution(instance, frame, history, samples, latest, config.analytics.maxCells)
  return finiteAndBounded(result, config.analytics.maxCells) ? result : empty(instance, frame, 'unavailable', 'resource-limit')
}
