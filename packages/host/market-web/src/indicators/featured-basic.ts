/** 已闭合烛形、双顶底和完整UTC开盘窗口；仅发布真实可知时刻的有限事件。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { discoverPivots } from './newfeatured-pivots.ts'
import type { ConfirmedPivot } from './newfeatured-pivots.ts'
import type {
  IndicatorAnnotationKey, IndicatorFrame, IndicatorInstance, IndicatorMarker, IndicatorPoint,
  IndicatorReason, IndicatorResult, IndicatorRuntimeConfig,
} from './types.ts'

type BasicInstance = Extract<IndicatorInstance, { kind: 'patterns' | 'opening-range' }>
type PatternInstance = Extract<BasicInstance, { kind: 'patterns' }>
interface Candidate { readonly first: ConfirmedPivot; readonly neck: ConfirmedPivot; readonly second: ConfirmedPivot }
const minute = 60_000
const day = 1_440 * minute
const openingMinutes = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 } as const

function base(frame: IndicatorFrame, instance: BasicInstance): IndicatorResult {
  return { algorithmVersion: 1, kind: instance.kind, placement: 'overlay', status: 'ready', reason: null,
    series: [], regions: [], candles: [], directions: [], unit: frame.market.contract.quoteAsset, anchorTime: null, markers: [] }
}

/** 可视修正柱覆盖历史同柱，合并只保留配置允许的最近窗口。 */
function merge(frame: IndicatorFrame, config: IndicatorRuntimeConfig): readonly MarketCandle[] {
  return [...new Map([...frame.history, ...frame.market.candles].map(candle => [candle.openTime, candle])).values()]
    .sort((left, right) => left.openTime - right.openTime).slice(-config.maxCandles)
}

function marker(kind: BasicInstance['kind'], candle: MarketCandle, labelKey: IndicatorAnnotationKey,
  direction: IndicatorMarker['direction'], colorIndex: number): IndicatorMarker {
  return { id: `${kind}:${labelKey}:${candle.openTime}`, openTime: candle.openTime,
    value: direction === 'up' ? candle.low : direction === 'down' ? candle.high : candle.close,
    confirmedAt: candle.closeTime + 1, labelKey, direction, colorIndex }
}

/** 烛形采用几何名单，不应用额外趋势过滤；吞没需要相邻反色实体。 */
function candlePatterns(instance: PatternInstance, candle: MarketCandle, previous: MarketCandle | undefined): readonly IndicatorMarker[] {
  const result: IndicatorMarker[] = []
  const { dojiRatio, shadowRatio } = instance.parameters
  const range = candle.high - candle.low
  const body = Math.abs(candle.close - candle.open)
  const upper = candle.high - Math.max(candle.open, candle.close)
  const lower = Math.min(candle.open, candle.close) - candle.low
  if (range > 0) {
    if (body <= range * dojiRatio) result.push(marker('patterns', candle, 'doji', 'neutral', 2))
    else if (lower >= shadowRatio * body && upper <= 0.5 * body) result.push(marker('patterns', candle, 'hammer', 'up', 0))
    else if (upper >= shadowRatio * body && lower <= 0.5 * body) result.push(marker('patterns', candle, 'shooting-star', 'down', 1))
  }
  if (previous === undefined || previous.closeTime + 1 !== candle.openTime) return result
  if (candle.close > candle.open && previous.close < previous.open && candle.open <= previous.close && candle.close >= previous.open
    && (candle.open < previous.close || candle.close > previous.open)) {
    result.push(marker('patterns', candle, 'bullish-engulfing', 'up', 0))
  }
  if (candle.close < candle.open && previous.close > previous.open && candle.open >= previous.close && candle.close <= previous.open
    && (candle.open > previous.close || candle.close < previous.open)) {
    result.push(marker('patterns', candle, 'bearish-engulfing', 'down', 1))
  }
  return result
}

/** 双峰谷必须顺次发生，间距和价格差均使用明示参数。 */
function candidate(pivots: readonly ConfirmedPivot[], instance: PatternInstance, positions: ReadonlyMap<number, number>): Candidate | null {
  if (pivots.length !== 3) return null
  const [first, neck, second] = pivots as readonly [ConfirmedPivot, ConfirmedPivot, ConfirmedPivot]
  if (first.kind !== second.kind || first.kind === neck.kind
    || first.openTime >= neck.openTime || neck.openTime >= second.openTime) return null
  const span = (positions.get(second.openTime) as number) - (positions.get(first.openTime) as number)
  const average = (first.value + second.value) / 2
  if (span > instance.parameters.lookback
    || Math.abs(first.value - second.value) > average * instance.parameters.tolerance / 100) return null
  return { first, neck, second }
}

function calculatePatterns(frame: IndicatorFrame, instance: PatternInstance,
  candles: readonly MarketCandle[], cutoff: number, config: IndicatorRuntimeConfig): IndicatorResult {
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const positions = new Map(candles.map((candle, index) => [candle.openTime, index]))
  const confirmed = new Map<number, ConfirmedPivot[]>()
  for (const pivot of discoverPivots(candles, instance.parameters.left, instance.parameters.right, cutoff)) {
    const group = confirmed.get(pivot.confirmedAt) ?? []
    group.push(pivot)
    confirmed.set(pivot.confirmedAt, group)
  }
  const markers: IndicatorMarker[] = []
  let pivots: readonly ConfirmedPivot[] = []
  let top: Candidate | null = null
  let bottom: Candidate | null = null
  let previous: MarketCandle | undefined
  for (const [index, candle] of candles.entries()) {
    if (candle.closeTime + 1 > cutoff) continue
    if (previous !== undefined && previous.closeTime + 1 !== candle.openTime) { pivots = []; top = null; bottom = null }
    for (const pivot of confirmed.get(candle.closeTime + 1) ?? []) {
      pivots = [...pivots, pivot].slice(-3)
      const next = candidate(pivots, instance, positions)
      if (pivot.kind === 'high') top = next
      else bottom = next
    }
    if (visible.has(candle.openTime)) markers.push(...candlePatterns(instance, candle, previous))
    if (top !== null && index - (positions.get(top.first.openTime) as number) > instance.parameters.lookback) top = null
    if (bottom !== null && index - (positions.get(bottom.first.openTime) as number) > instance.parameters.lookback) bottom = null
    if (top !== null && previous !== undefined && previous.close >= top.neck.value && candle.close < top.neck.value) {
      if (visible.has(candle.openTime)) markers.push(marker('patterns', candle, 'double-top', 'down', 1))
      top = null
    }
    if (bottom !== null && previous !== undefined && previous.close <= bottom.neck.value && candle.close > bottom.neck.value) {
      if (visible.has(candle.openTime)) markers.push(marker('patterns', candle, 'double-bottom', 'up', 0))
      bottom = null
    }
    previous = candle
  }
  return { ...base(frame, instance), markers: markers.slice(-config.maxRegions) }
}

/** 检查00:00起的每根闭合K线，不能用越过窗口边界的长柱近似。 */
function openingWindow(candles: readonly MarketCandle[], start: number, end: number,
  duration: number, cutoff: number): readonly MarketCandle[] | null {
  const window = candles.filter(candle => candle.openTime >= start && candle.openTime < end)
  const count = (end - start) / duration
  if (window.length !== count || window.some((candle, index) => candle.openTime !== start + index * duration
    || candle.closeTime + 1 !== start + (index + 1) * duration || candle.closeTime + 1 > cutoff)) return null
  return window
}

function calculateOpening(frame: IndicatorFrame, instance: Extract<BasicInstance, { kind: 'opening-range' }>,
  candles: readonly MarketCandle[], cutoff: number, config: IndicatorRuntimeConfig): IndicatorResult {
  const interval = frame.market.interval
  const baseMinutes = interval in openingMinutes ? openingMinutes[interval as keyof typeof openingMinutes] : undefined
  if (baseMinutes === undefined || instance.parameters.minutes % baseMinutes !== 0) {
    return { ...base(frame, instance), status: 'unavailable', reason: 'unsupported-interval' }
  }
  const duration = baseMinutes * minute
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const days = [...new Set(frame.market.candles.map(candle => Math.floor(candle.openTime / day) * day))]
  const upper: IndicatorPoint[] = []
  const lower: IndicatorPoint[] = []
  const markers: IndicatorMarker[] = []
  let missing: IndicatorReason | null = null
  for (const start of days) {
    const end = start + instance.parameters.minutes * minute
    const window = openingWindow(candles, start, end, duration, cutoff)
    if (window === null) { missing = cutoff < end ? 'not-enough-data' : 'anchor-incomplete'; continue }
    const high = Math.max(...window.map(candle => candle.high))
    const low = Math.min(...window.map(candle => candle.low))
    let expected = end
    let connected = true
    let up = false
    let down = false
    for (const candle of candles) {
      if (candle.openTime < end || candle.openTime >= start + day || candle.openTime > cutoff) continue
      if (visible.has(candle.openTime)) {
        upper.push({ openTime: candle.openTime, value: high, confirmedAt: end })
        lower.push({ openTime: candle.openTime, value: low, confirmedAt: end })
      }
      if (candle.openTime !== expected || candle.closeTime + 1 !== candle.openTime + duration) connected = false
      expected = candle.closeTime + 1
      if (!connected || candle.closeTime + 1 > cutoff) continue
      if (!up && candle.close > high) {
        up = true
        if (visible.has(candle.openTime)) markers.push(marker('opening-range', candle, 'opening-up', 'up', 2))
      }
      if (!down && candle.close < low) {
        down = true
        if (visible.has(candle.openTime)) markers.push(marker('opening-range', candle, 'opening-down', 'down', 3))
      }
    }
  }
  const result: IndicatorResult = { ...base(frame, instance), anchorTime: Math.min(...days),
    series: upper.length === 0 ? [] : [{ key: 'upper', type: 'line', colorIndex: 0, points: upper },
      { key: 'lower', type: 'line', colorIndex: 1, points: lower }], markers: markers.slice(-config.maxRegions) }
  if (missing === null) return result
  if (missing === 'anchor-incomplete' && frame.historyStatus !== 'ready') {
    return { ...result, status: frame.historyStatus, reason: frame.historyStatus === 'loading' ? 'source-pending' : 'source-error' }
  }
  return { ...result, status: 'warming', reason: missing }
}

/**
 * 计算限定七类形态或UTC首N分钟区间；事件上限沿用maxRegions，历史与可视柱总数不超过maxCandles。
 * @param frame - 真实基础轴与历史锚点；未闭合柱不生成事件。
 * @param instance - 已校验的形态或开盘范围参数，其他种类交由其计算器。
 * @param config - Host注入的历史和事件资源上限。
 * @returns 价格叠加、闭合事件及缺少锚点的明确状态；其他种类返回null。
 */
export function calculateFeaturedBasic(frame: IndicatorFrame, instance: IndicatorInstance,
  config: IndicatorRuntimeConfig): IndicatorResult | null {
  if (instance.kind !== 'patterns' && instance.kind !== 'opening-range') return null
  const last = frame.market.candles.at(-1)
  if (last === undefined) return { ...base(frame, instance), status: 'warming', reason: 'not-enough-data' }
  const cutoff = Math.min(frame.now, last.closeTime + 1)
  const candles = merge(frame, config)
  return instance.kind === 'patterns' ? calculatePatterns(frame, instance, candles, cutoff, config)
    : calculateOpening(frame, instance, candles, cutoff, config)
}
