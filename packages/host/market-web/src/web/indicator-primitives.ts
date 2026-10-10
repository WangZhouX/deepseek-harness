/** 指标扩展使用图表原生渲染周期；不补充时间点，不拥有额外事件或动画循环。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type {
  AutoscaleInfo, IPrimitivePaneRenderer, IPrimitivePaneView, IPanePrimitive, IPanePrimitivePaneView,
  ISeriesPrimitive, Logical, PaneAttachedParameter, SeriesAttachedParameter,
} from 'lightweight-charts'
import type { IndicatorOverlayCandle, IndicatorRegion, IndicatorSegment, IndicatorZone } from '../indicators/types.ts'

/** 图元只消费已经计算的价格区域、独立事件连接段与源K线。 */
export interface IndicatorPrimitiveData {
  readonly regions: readonly IndicatorRegion[]
  readonly candles: readonly IndicatorOverlayCandle[]
  readonly segments?: readonly (IndicatorSegment & { readonly text: string })[]
  readonly zones?: readonly (IndicatorZone & { readonly text: string })[]
  readonly baseCandles: readonly MarketCandle[]
  /** 来自已经校验的实例偏好，至少包含一个主色。 */
  readonly colors: readonly string[]
  /** 一目云仅填充，价差区域沿用状态透明度和边框。 */
  readonly regionStyle?: 'cloud'
  readonly lineWidth: 1 | 2 | 3 | 4
  readonly now: number
}

/**
 * 将源毫秒时间映射到基础K线的逻辑位置，轴外使用边界K线的真实时长外推。
 * @param candles - 已有轴点，按开盘时间升序。
 * @param time - 源开盘或结束时间。
 * @returns 空轴返回null，其余位置允许在轴外，由画布裁剪。
 */
export function logicalAtTime(candles: readonly MarketCandle[], time: number): number | null {
  if (candles.length === 0) return null
  let low = 0
  let high = candles.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((candles.at(middle) as MarketCandle).openTime < time) low = middle + 1
    else high = middle
  }
  if (low < candles.length && (candles.at(low) as MarketCandle).openTime === time) return low
  if (low === 0 || low === candles.length) {
    const index = low === 0 ? 0 : candles.length - 1
    const edge = candles.at(index) as MarketCandle
    return index + (time - edge.openTime) / Math.max(1, edge.closeTime + 1 - edge.openTime)
  }
  const before = (candles.at(low - 1) as MarketCandle).openTime
  return low - 1 + (time - before) / ((candles.at(low) as MarketCandle).openTime - before)
}

/** 价格区域、云层、独立事件连接段与源K线的原生图元，绘制时读取当前坐标。 */
export class IndicatorOverlayPrimitive implements ISeriesPrimitive {
  private data: IndicatorPrimitiveData
  private attachment: SeriesAttachedParameter | undefined
  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target) => {
      const attachment = this.attachment
      if (attachment === undefined) return
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        const colors = this.data.colors as readonly [string, ...string[]]
        const x = (time: number): number | null => {
          const logical = logicalAtTime(this.data.baseCandles, time)
          return logical === null ? null : attachment.chart.timeScale().logicalToCoordinate(logical as Logical)
        }
        const y = (price: number): number | null => attachment.series.priceToCoordinate(price)
        const span = (from: number, to: number): readonly [number, number] | null => {
          const left = x(from), right = x(to)
          return left === null || right === null ? null : [Math.min(left, right), Math.max(left, right)]
        }
        context.save()
        context.beginPath()
        context.rect(0, 0, mediaSize.width, mediaSize.height)
        context.clip()
        context.lineWidth = this.data.lineWidth
        for (const region of this.data.regions) {
          const horizontal = span(region.from, region.to)
          const upper = y(region.upper), lower = y(region.lower)
          if (horizontal === null || upper === null || lower === null) continue
          const left = Math.max(0, horizontal[0]), right = Math.min(mediaSize.width, horizontal[1])
          const top = Math.max(0, Math.min(upper, lower)), bottom = Math.min(mediaSize.height, Math.max(upper, lower))
          if (right <= left || bottom <= top) continue
          const color = colors[region.direction === 'up' ? 0 : 1] ?? colors[0]
          context.fillStyle = color
          context.strokeStyle = color
          context.globalAlpha = this.data.regionStyle === 'cloud' ? 0.14 : region.status === 'open' ? 0.14 : region.status === 'touched' ? 0.1 : 0.04
          context.fillRect(left, top, right - left, bottom - top)
          if (this.data.regionStyle !== 'cloud') {
            context.globalAlpha = region.status === 'filled' ? 0.2 : 0.5
            context.setLineDash([])
            context.strokeRect(left, top, right - left, bottom - top)
          }
        }
        for (const zone of this.data.zones ?? []) {
          if (zone.confirmedAt > this.data.now) continue
          const horizontal = span(zone.from, zone.to)
          const upper = y(zone.upper), lower = y(zone.lower)
          if (horizontal === null || upper === null || lower === null) continue
          const left = Math.max(0, horizontal[0]), right = Math.min(mediaSize.width, horizontal[1])
          const top = Math.max(0, Math.min(upper, lower)), bottom = Math.min(mediaSize.height, Math.max(upper, lower))
          if (right <= left || bottom <= top) continue
          const invalidated = zone.status === 'invalidated' && zone.to <= this.data.now
          const color = colors[zone.colorIndex] ?? colors[0]
          context.fillStyle = color
          context.strokeStyle = color
          context.globalAlpha = invalidated ? 0.04 : 0.1
          context.fillRect(left, top, right - left, bottom - top)
          context.globalAlpha = invalidated ? 0.25 : 0.6
          context.setLineDash(invalidated ? [4, 3] : [])
          context.strokeRect(left, top, right - left, bottom - top)
          context.font = '11px Inter, system-ui, sans-serif'
          context.fillText(zone.text, left + 3, top + 12, Math.max(1, right - left - 3))
        }
        for (const segment of this.data.segments ?? []) {
          if (segment.confirmedAt > this.data.now) continue
          const fromX = x(segment.from), toX = x(segment.to), fromY = y(segment.fromValue), toY = y(segment.toValue)
          if (fromX === null || toX === null || fromY === null || toY === null) continue
          if (Math.max(fromX, toX) < 0 || Math.min(fromX, toX) > mediaSize.width
            || Math.max(fromY, toY) < 0 || Math.min(fromY, toY) > mediaSize.height) continue
          const color = colors[segment.colorIndex] ?? colors[0]
          context.strokeStyle = color
          context.fillStyle = color
          context.globalAlpha = 1
          context.setLineDash([])
          context.beginPath()
          context.moveTo(fromX, fromY)
          context.lineTo(toX, toY)
          context.stroke()
          context.font = '11px Inter, system-ui, sans-serif'
          context.fillText(segment.text, (fromX + toX) / 2, (fromY + toY) / 2 - 4, Math.max(1, mediaSize.width))
        }
        for (const overlay of this.data.candles) {
          const candle = overlay.candle
          const horizontal = span(candle.openTime, candle.closeTime + 1)
          const open = y(candle.open), close = y(candle.close), high = y(candle.high), low = y(candle.low)
          if (horizontal === null || open === null || close === null || high === null || low === null) continue
          const padding = Math.min(4, (horizontal[1] - horizontal[0]) * 0.1)
          const left = Math.max(0, horizontal[0] + padding), right = Math.min(mediaSize.width, horizontal[1] - padding)
          if (right <= left) continue
          const color = colors[candle.close >= candle.open ? 0 : 1] ?? colors[0]
          const provisional = overlay.confirmedAt > this.data.now
          context.fillStyle = color
          context.strokeStyle = color
          context.setLineDash(provisional ? [4, 3] : [])
          context.globalAlpha = provisional ? 0.08 : 0.16
          const top = Math.min(open, close), height = Math.max(1, Math.abs(close - open))
          context.fillRect(left, top, right - left, height)
          context.globalAlpha = provisional ? 0.45 : 0.7
          context.strokeRect(left, top, right - left, height)
          const center = (horizontal[0] + horizontal[1]) / 2
          context.beginPath()
          context.moveTo(center, high)
          context.lineTo(center, low)
          context.stroke()
        }
        context.restore()
      })
    },
  }
  private readonly views: readonly IPrimitivePaneView[] = [{ zOrder: () => 'bottom', renderer: () => this.renderer }]

  constructor(initial: IndicatorPrimitiveData) { this.data = initial }

  /**
   * 更新图元输入，重绘由所属图表调度。
   * @param next - 当前基础时间轴、计算结果和实例样式。
   */
  setData(next: IndicatorPrimitiveData): void { this.data = next; this.attachment?.requestUpdate() }
  /**
   * 原生图表挂载时注入坐标能力。
   * @param attachment - 图表提供的坐标、价格序列和重绘能力。
   */
  attached(attachment: SeriesAttachedParameter): void { this.attachment = attachment; attachment.requestUpdate() }
  /** 移除后不再持有图表和更新回调。 */
  detached(): void { this.attachment = undefined }
  /** 图表复用稳定的原生视图集合。 */
  paneViews(): readonly IPrimitivePaneView[] { return this.views }

  /**
   * 将当前可见源图形的价格合并到基础价格轴。
   * @param start - 当前可见范围的起始逻辑位置。
   * @param end - 当前可见范围的结束逻辑位置。
   */
  autoscaleInfo(start: number, end: number): AutoscaleInfo | null {
    const values: number[] = []
    const intersects = (from: number, to: number): boolean => {
      const left = logicalAtTime(this.data.baseCandles, from), right = logicalAtTime(this.data.baseCandles, to)
      return left !== null && right !== null && right >= start && left <= end
    }
    for (const region of this.data.regions) {
      if (intersects(region.from, region.to)) values.push(region.lower, region.upper)
    }
    for (const zone of this.data.zones ?? []) {
      if (zone.confirmedAt <= this.data.now && intersects(zone.from, zone.to)) values.push(zone.lower, zone.upper)
    }
    for (const segment of this.data.segments ?? []) {
      if (segment.confirmedAt > this.data.now) continue
      const from = logicalAtTime(this.data.baseCandles, segment.from), to = logicalAtTime(this.data.baseCandles, segment.to)
      if (from === null || to === null || Math.max(from, to) < start || Math.min(from, to) > end) continue
      if (from === to) values.push(segment.fromValue, segment.toValue)
      else {
        const valueAt = (logical: number): number => segment.fromValue
          + (segment.toValue - segment.fromValue) * (logical - from) / (to - from)
        values.push(valueAt(Math.max(start, Math.min(from, to))), valueAt(Math.min(end, Math.max(from, to))))
      }
    }
    for (const { candle } of this.data.candles) {
      if (intersects(candle.openTime, candle.closeTime + 1)) values.push(candle.low, candle.high)
    }
    return values.length === 0 ? null : { priceRange: { minValue: Math.min(...values), maxValue: Math.max(...values) } }
  }
}

/** 主图右上角的结构状态面板；不拥有时间轴、价格轴或网络来源。 */
export class IndicatorStructurePrimitive implements IPanePrimitive {
  private rows: readonly { readonly text: string; readonly color: string }[]
  private background: string
  private requestUpdate: (() => void) | undefined
  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target) => {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        const width = Math.min(230, Math.max(0, mediaSize.width - 16))
        const height = Math.min(this.rows.length * 18 + 12, Math.max(0, mediaSize.height - 16))
        if (width === 0 || height === 0) return
        const left = mediaSize.width - width - 8
        context.save()
        context.beginPath()
        context.rect(left, 8, width, height)
        context.clip()
        context.globalAlpha = 0.94
        context.fillStyle = this.background
        context.fillRect(left, 8, width, height)
        context.globalAlpha = 1
        context.font = '11px Inter, system-ui, sans-serif'
        for (const [index, row] of this.rows.entries()) {
          context.fillStyle = row.color
          context.fillText(row.text, left + 8, 25 + index * 18, Math.max(1, width - 16))
        }
        context.restore()
      })
    },
  }
  private readonly views: readonly IPanePrimitivePaneView[] = [{ zOrder: () => 'top', renderer: () => this.renderer }]

  /**
   * 创建已本地化的结构状态面板。
   * @param rows - 标题及各来源周期的独立状态行。
   * @param background - 当前图表背景。
   */
  constructor(rows: readonly { readonly text: string; readonly color: string }[], background: string) {
    this.rows = rows
    this.background = background
  }

  /**
   * 替换已本地化的结构状态与颜色，重绘由原生pane调度。
   * @param rows - 标题及各来源周期的独立状态行。
   * @param background - 当前图表的背景颜色。
   */
  setRows(rows: readonly { readonly text: string; readonly color: string }[], background: string): void {
    this.rows = rows
    this.background = background
    this.requestUpdate?.()
  }
  /**
   * 挂载后只持有原生重绘能力。
   * @param attachment - 所属pane的挂载信息。
   */
  attached(attachment: PaneAttachedParameter): void { this.requestUpdate = attachment.requestUpdate; this.requestUpdate() }
  /** 移除后释放原生pane的更新回调。 */
  detached(): void { this.requestUpdate = undefined }
  /**
   * 返回稳定的原生视图集合。
   * @returns 主图前景中的结构状态视图。
   */
  paneViews(): readonly IPanePrimitivePaneView[] { return this.views }
}

/** 文本图例附着到原生pane，分隔条调整、缩放和全屏无需额外同步事件。 */
export class IndicatorLegendPrimitive implements IPanePrimitive {
  private text: string
  private color: string
  private requestUpdate: (() => void) | undefined
  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target) => {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save()
        context.font = '11px Inter, system-ui, sans-serif'
        context.fillStyle = this.color
        this.text.split('\n').forEach((line, index) => { context.fillText(line, 8, 16 + index * 16, Math.max(1, mediaSize.width - 16)) })
        context.restore()
      })
    },
  }
  private readonly views: readonly IPanePrimitivePaneView[] = [{ zOrder: () => 'top', renderer: () => this.renderer }]

  constructor(text: string, color: string) { this.text = text; this.color = color }
  /**
   * 只替换文字与颜色，不改变pane数据或范围。
   * @param text - 支持换行的本地化图例文字。
   * @param color - 实例偏好指定的文字颜色。
   */
  setText(text: string, color: string): void { this.text = text; this.color = color; this.requestUpdate?.() }
  /**
   * 挂载到原生pane。
   * @param attachment - 图表提供的pane挂载信息和重绘能力。
   */
  attached(attachment: PaneAttachedParameter): void { this.requestUpdate = attachment.requestUpdate; this.requestUpdate() }
  /** 释放图表更新回调。 */
  detached(): void { this.requestUpdate = undefined }
  /** 图表复用稳定的原生视图集合。 */
  paneViews(): readonly IPanePrimitivePaneView[] { return this.views }
}
