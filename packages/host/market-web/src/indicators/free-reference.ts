/** 真实现货、单到期期权链和精确对齐参考合约的有界计算；不补造辅助数据。 */
import type { MarketCandle, MarketOptionChain } from '@deepseek-ai/dsh-host-market-binance'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { projectAnnotations } from './annotations.ts'
import { stepConfirmedPivots } from './newfeatured-pivots.ts'
import type { ConfirmedPivot } from './newfeatured-pivots.ts'
import type { FormulaState } from './runtime-types.ts'
import type {
  IndicatorFrame, IndicatorInstance, IndicatorMarker, IndicatorPoint, IndicatorResult, IndicatorRuntimeConfig,
  IndicatorSegment, IndicatorSupplementalSource,
} from './types.ts'

type ReferenceInstance = Extract<IndicatorInstance, { kind: 'spot-net-inflow' | 'max-pain' | 'smt-divergence' }>
type SmtInstance = Extract<ReferenceInstance, { kind: 'smt-divergence' }>
const emptyState: FormulaState = { windows: {}, values: {}, counts: {} }

function empty(frame: IndicatorFrame, instance: ReferenceInstance, status: IndicatorResult['status'], reason: IndicatorResult['reason']): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: instance.kind === 'spot-net-inflow' ? 'pane' : 'overlay', status, reason,
    series: [], regions: [], candles: [], directions: [], markers: [], segments: [],
    unit: frame.market.contract.quoteAsset, anchorTime: null }
}

function read<Data>(
  source: IndicatorSupplementalSource<Data> | undefined, base: IndicatorResult, unavailable: IndicatorResult['reason'],
): { readonly data: Data } | { readonly result: IndicatorResult } {
  if (source === undefined) return { result: { ...base, status: 'loading', reason: 'source-pending' } }
  const status = source.status
  switch (status) {
    case 'loading': return { result: { ...base, status: 'loading', reason: 'source-pending' } }
    case 'error': return { result: { ...base, status: 'error', reason: 'source-error' } }
    case 'unavailable': return { result: { ...base, status: 'unavailable', reason: unavailable } }
    case 'ready': return source.data === null ? { result: { ...base, status: 'loading', reason: 'source-pending' } } : { data: source.data }
    /* v8 ignore next 2 -- 辅助来源状态的封闭联合已穷尽。 */
    default: return assertNever(status)
  }
}

function spot(frame: IndicatorFrame, instance: ReferenceInstance): IndicatorResult {
  const base = empty(frame, instance, 'warming', 'not-enough-data')
  const loaded = read(frame.supplemental?.spot, base, 'unsupported-underlying')
  if ('result' in loaded) return loaded.result
  const data = loaded.data
  const contract = frame.market.contract
  if (data.symbol !== frame.market.symbol || data.baseAsset !== contract.baseAsset || data.quoteAsset !== contract.quoteAsset) {
    return { ...base, status: 'unavailable', reason: 'reference-misaligned' }
  }
  const rows = new Map(data.candles.map(candle => [candle.openTime, candle]))
  const points: IndicatorPoint[] = []
  let missing = false
  let misaligned = false
  for (const candle of frame.market.candles) {
    if (candle.openTime > frame.now) continue
    const corresponding = rows.get(candle.openTime)
    if (corresponding === undefined || corresponding.closeTime !== candle.closeTime) { misaligned = true; continue }
    const total = corresponding.quoteVolume
    const buy = corresponding.takerBuyQuoteVolume
    if (total === null || buy === null || buy === undefined || total.kind !== 'quote-asset' || buy.kind !== 'quote-asset'
      || total.unit !== data.quoteAsset || buy.unit !== data.quoteAsset) { missing = true; continue }
    const value = buy.value - (total.value - buy.value)
    if (!Number.isFinite(value)) return { ...base, status: 'unavailable', reason: 'resource-limit' }
    points.push({ openTime: candle.openTime, value, confirmedAt: corresponding.closeTime + 1 })
  }
  const result: IndicatorResult = { ...base, series: [{ key: 'buy-sell-delta', type: 'histogram', colorIndex: 0, negativeColorIndex: 1, points }] }
  return missing ? { ...result, status: 'unavailable', reason: 'taker-data-missing' }
    : misaligned ? { ...result, status: 'unavailable', reason: 'reference-misaligned' }
      : points.length > 0 ? { ...result, status: 'ready', reason: null } : result
}

function minimumPayout(chain: MarketOptionChain): number | null {
  const strikes = [...new Set(chain.contracts.map(contract => contract.strike))].sort((left, right) => left - right)
  let best = strikes[0] as number
  let minimum = Infinity
  for (const strike of strikes) {
    let payout = 0
    for (const contract of chain.contracts) {
      // OI缺失在调用前整体拒绝；不使用缺失值的零回退。
      const interest = contract.openInterest as number
      payout += interest * (contract.side === 'CALL' ? Math.max(strike - contract.strike, 0) : Math.max(contract.strike - strike, 0))
    }
    if (!Number.isFinite(payout)) return null
    if (payout < minimum) { minimum = payout; best = strike }
  }
  return best
}

function maxPain(frame: IndicatorFrame, instance: ReferenceInstance, maximum: number): IndicatorResult {
  const base = empty(frame, instance, 'warming', 'not-enough-data')
  const contract = frame.market.contract
  if (contract.baseAsset !== 'BTC' && contract.baseAsset !== 'ETH') return { ...base, status: 'unavailable', reason: 'unsupported-underlying' }
  if (contract.quoteAsset !== 'USDT') return { ...base, status: 'unavailable', reason: 'unsupported-product' }
  const loaded = read(frame.supplemental?.options, base, 'unsupported-underlying')
  if ('result' in loaded) return loaded.result
  const chain = loaded.data
  if (chain.underlying !== contract.baseAsset || chain.contracts.some(row => row.unit !== 1)) {
    return { ...base, status: 'unavailable', reason: 'unsupported-underlying' }
  }
  if (chain.expiryDate <= frame.now || chain.contracts.length === 0
    || chain.contracts.some(row => row.openInterest === null || row.expiryDate !== chain.expiryDate)) {
    return { ...base, status: 'unavailable', reason: 'option-oi-incomplete' }
  }
  if (chain.contracts.length > maximum) return { ...base, status: 'unavailable', reason: 'resource-limit' }
  const current = frame.market.candles.findLast(candle => candle.openTime <= frame.now && candle.closeTime >= frame.now)
  if (chain.observedAt > frame.now || current === undefined) return base
  const value = minimumPayout(chain)
  if (value === null) return { ...base, status: 'unavailable', reason: 'resource-limit' }
  return { ...base, status: 'ready', reason: null,
    series: [{ key: 'max-pain', type: 'line', colorIndex: 0,
      points: [{ openTime: current.openTime, value, confirmedAt: Math.max(chain.observedAt, current.openTime) }] }],
    summaries: [{ key: 'max-pain', value, unit: chain.quoteAsset, observedAt: chain.observedAt }] }
}

function smt(frame: IndicatorFrame, instance: SmtInstance, config: IndicatorRuntimeConfig): IndicatorResult {
  const base = empty(frame, instance, 'warming', 'not-enough-data')
  const { peerSymbol, left, right, minSeparation, maxSeparation } = instance.parameters
  if (frame.market.product !== 'usdm') return { ...base, status: 'unavailable', reason: 'unsupported-product' }
  if (peerSymbol === frame.market.symbol) return { ...base, status: 'unavailable', reason: 'reference-same-symbol' }
  const loaded = read(frame.supplemental?.reference, base, 'reference-misaligned')
  if ('result' in loaded) return loaded.result
  const peer = loaded.data
  if (peer.symbol !== peerSymbol || peer.product !== frame.market.product || peer.interval !== frame.market.interval
    || peer.contract.symbol !== peer.symbol || peer.contract.quoteAsset !== frame.market.contract.quoteAsset) {
    return { ...base, status: 'unavailable', reason: 'reference-misaligned' }
  }
  // 辅助响应晚到不能把主行情中尚未收盘时取得的快照升级为最终柱。
  const confirmedThrough = Math.min(frame.now, frame.market.updatedAt, peer.updatedAt)
  const combined = [...new Map([...frame.history, ...frame.market.candles].map(candle => [candle.openTime, candle])).values()]
    .sort((a, b) => a.openTime - b.openTime).slice(-config.maxCandles)
  const visibleStart = frame.market.candles[0]?.openTime ?? Infinity
  const firstVisible = combined.findIndex(candle => candle.openTime >= visibleStart)
  const rows = firstVisible < 0 ? [] : combined.slice(Math.max(0, firstVisible - maxSeparation - left - right))
  const reference = new Map(peer.candles.map(candle => [candle.openTime, candle]))
  const markers: IndicatorMarker[] = []
  const segments: IndicatorSegment[] = []
  let anchors: Partial<Record<ConfirmedPivot['kind'], ConfirmedPivot>> = {}
  let state = emptyState
  let previous: MarketCandle | null = null
  let ready = false
  let misaligned = false
  for (const candle of rows) {
    if (candle.openTime > confirmedThrough) continue
    const counterpart = reference.get(candle.openTime)
    const gap = previous !== null && previous.closeTime + 1 !== candle.openTime
    if (gap) { anchors = {}; state = emptyState; previous = null }
    if (counterpart === undefined || counterpart.closeTime !== candle.closeTime) {
      anchors = {}; state = emptyState; previous = null; misaligned = true; continue
    }
    const step = stepConfirmedPivots(candle, previous, state, left, right, confirmedThrough)
    state = step.state
    previous = candle
    ready = step.ready
    for (const pivot of step.pivots) {
      const old = anchors[pivot.kind]
      anchors[pivot.kind] = pivot
      if (old === undefined) continue
      const separation = pivot.index - old.index
      if (separation < minSeparation || separation > maxSeparation) continue
      // 配对连续窗口已检查每根时间；两个锚点必定有原时刻的参考柱。
      const first = reference.get(old.openTime) as MarketCandle
      const second = reference.get(pivot.openTime) as MarketCandle
      const bullish = pivot.kind === 'low' && pivot.value < old.value && second.low >= first.low
      const bearish = pivot.kind === 'high' && pivot.value > old.value && second.high <= first.high
      if (!bullish && !bearish) continue
      const event = { id: `smt-${pivot.kind}-${old.openTime}-${pivot.openTime}`, confirmedAt: pivot.confirmedAt,
        labelKey: bullish ? 'bullish-divergence' as const : 'bearish-divergence' as const,
        direction: bullish ? 'up' as const : 'down' as const, colorIndex: bullish ? 0 : 1 }
      markers.push({ ...event, openTime: candle.openTime, value: bullish ? candle.low : candle.high })
      segments.push({ ...event, from: old.openTime, to: pivot.openTime, fromValue: old.value, toValue: pivot.value })
    }
  }
  const projected = projectAnnotations(frame, { markers, segments, zones: [] }, config.maxRegions)
  const result: IndicatorResult = { ...base, markers: projected.markers, segments: projected.segments }
  if (misaligned) return { ...result, status: 'unavailable', reason: 'reference-misaligned' }
  return ready ? { ...result, status: 'ready', reason: null }
    : frame.historyStatus === 'loading' ? { ...result, status: 'loading', reason: 'source-pending' }
      : frame.historyStatus === 'error' ? { ...result, status: 'error', reason: 'source-error' } : result
}

/**
 * 按实际独立辅助来源计算现货成交额差、当前期权最大痛点或本地双合约SMT背离。
 * @param instance - 已校验的指标参数；本模块不归属的种类返回null。
 * @param frame - 真实基础轴、历史和身份独立的辅助来源，不插值或用主合约代替参考行情。
 * @param config - Host注入的资源上限；未启用analytics时返回明确不可用。
 * @returns 有真实单位、形成时刻和来源状态的结果；当前OI快照只落在覆盖now的真实柱，不回填历史。
 */
export function calculateFreeReference(
  instance: IndicatorInstance, frame: IndicatorFrame, config: IndicatorRuntimeConfig,
): IndicatorResult | null {
  if (instance.kind !== 'spot-net-inflow' && instance.kind !== 'max-pain' && instance.kind !== 'smt-divergence') return null
  if (config.analytics === undefined || frame.market.candles.length > config.maxCandles) {
    return empty(frame, instance, 'unavailable', 'resource-limit')
  }
  switch (instance.kind) {
    case 'spot-net-inflow': return spot(frame, instance)
    case 'max-pain': return maxPain(frame, instance, config.analytics.maxCells)
    case 'smt-divergence': return smt(frame, instance, config)
    /* v8 ignore next 2 -- 归属的闭合指标种类已穷尽。 */
    default: return assertNever(instance)
  }
}
