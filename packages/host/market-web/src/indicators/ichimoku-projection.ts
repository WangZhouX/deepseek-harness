/** 一目均衡表按连续真实基础柱位移，保留形成时刻并限制云区间数量。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { RawFormulaSample } from './runtime-types.ts'
import type { IndicatorFrame, IndicatorPoint, IndicatorRegion, IndicatorSeriesKey } from './types.ts'

/** 位移后的可视曲线、云区间及按形成位置排序的原始样本。 */
export interface IchimokuProjection {
  readonly points: ReadonlyMap<IndicatorSeriesKey, readonly IndicatorPoint[]>
  readonly regions: readonly IndicatorRegion[]
  readonly ordered: readonly RawFormulaSample[]
}

function continuous(axis: readonly MarketCandle[], from: number, to: number): boolean {
  for (let index = Math.min(from, to); index < Math.max(from, to); index++) {
    if ((axis[index] as MarketCandle).closeTime + 1 !== (axis[index + 1] as MarketCandle).openTime) return false
  }
  return true
}

/**
 * 将先行线和迟行线投影到已有真实基础轴；不跨缺失柱，也不生成未来轴点。
 * @param frame - 原始基础轴和预热历史。
 * @param displacement - 已校验的正整数位移根数。
 * @param samples - 形成柱上的原始数值，包含有限个裁剪前样本。
 * @param maxCloudSamples - 最多保留的云样本数，使用基础K线资源预算。
 * @returns 投影数值与有界云区间；确认时刻仍属于形成柱。
 */
export function projectIchimoku(
  frame: IndicatorFrame, displacement: number, samples: readonly RawFormulaSample[], maxCloudSamples: number,
): IchimokuProjection {
  const ordered = [...new Map(samples.map(sample => [sample.candle.openTime, sample])).values()]
    .sort((left, right) => left.candle.openTime - right.candle.openTime)
  const axis = [...new Map([...ordered.map(sample => sample.candle), ...frame.history, ...frame.market.candles]
    .map(candle => [candle.openTime, candle])).values()].sort((left, right) => left.openTime - right.openTime)
  const indices = new Map(axis.map((candle, index) => [candle.openTime, index]))
  const visible = new Set(frame.market.candles.map(candle => candle.openTime))
  const latestVisible = frame.market.candles.reduce((latest, candle) => Math.max(latest, candle.openTime), -Infinity)
  const points = new Map<IndicatorSeriesKey, IndicatorPoint[]>()
  for (const sample of ordered) {
    if (sample.candle.openTime > latestVisible) continue
    const source = indices.get(sample.candle.openTime) as number
    for (const value of sample.values) {
      const shift = value.key === 'senkouA' || value.key === 'senkouB' ? displacement : value.key === 'chikou' ? -displacement : 0
      const targetIndex = source + shift
      const target = axis[targetIndex]
      if (target === undefined || !visible.has(target.openTime) || !Number.isFinite(value.value)) continue
      if (!continuous(axis, source, targetIndex)) continue
      let output = points.get(value.key)
      if (output === undefined) { output = []; points.set(value.key, output) }
      output.push({ openTime: target.openTime, value: value.value, confirmedAt: sample.candle.closeTime + 1 })
    }
  }
  const spanA = new Map((points.get('senkouA') ?? []).map(point => [point.openTime, point]))
  const spanB = new Map((points.get('senkouB') ?? []).map(point => [point.openTime, point]))
  const regions: IndicatorRegion[] = []
  for (const candle of frame.market.candles) {
    const left = spanA.get(candle.openTime)
    const right = spanB.get(candle.openTime)
    if (left === undefined || right === undefined) continue
    regions.push({ from: candle.openTime, to: candle.closeTime + 1, lower: Math.min(left.value, right.value),
      upper: Math.max(left.value, right.value), direction: left.value >= right.value ? 'up' : 'down',
      confirmedAt: Math.max(left.confirmedAt, right.confirmedAt), status: 'open' })
  }
  return { points, regions: regions.slice(-maxCloudSamples), ordered }
}
