/** 免费真实成交与盘口的价格图元，不拥有行情采集或时间轴。 */
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter } from 'lightweight-charts'
import type { IndicatorHeatmap, IndicatorProfile } from '../indicators/types.ts'
import { logicalAtTime } from './indicator-primitives.ts'

const amountFormat = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumSignificantDigits: 3 })

function priceBand(
  series: SeriesAttachedParameter['series'], lower: number, upper: number, height: number,
): readonly [number, number] | null {
  const low = series.priceToCoordinate(lower), high = series.priceToCoordinate(upper)
  if (low === null || high === null) return null
  const padding = Math.abs(high - low) < 1 ? 0.5 : 0
  const top = Math.max(0, Math.min(low, high) - padding), bottom = Math.min(height, Math.max(low, high) + padding)
  return bottom <= top ? null : [top, bottom - top]
}

/** 原始样本的可知时刻、基础轴和所属实例样式。 */
export interface IndicatorFreePrimitiveData {
  readonly heatmap: IndicatorHeatmap | undefined
  readonly profile: IndicatorProfile | undefined
  readonly candles: readonly MarketCandle[]
  readonly colors: readonly string[]
  readonly textColor: string
  readonly knownAt: number
}

/** 足迹、真实采样热图与水平价格分布共用原生绘图生命周期，不扩大基础价格轴。 */
export class IndicatorFreePrimitive implements ISeriesPrimitive {
  private data: IndicatorFreePrimitiveData
  private attachment: SeriesAttachedParameter | undefined
  private readonly renderer: IPrimitivePaneRenderer = {
    draw: (target) => {
      const attachment = this.attachment
      if (attachment === undefined || this.data.candles.length === 0) return
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        if (mediaSize.width === 0 || mediaSize.height === 0) return
        const colors = this.data.colors as readonly [string, ...string[]]
        const x = (time: number): number | null => attachment.chart.timeScale()
          .logicalToCoordinate(logicalAtTime(this.data.candles, time) as Logical)
        const paint = (left: number, top: number, width: number, height: number, colorIndex: number, alpha: number): void => {
          if (width <= 0) return
          context.fillStyle = colors[colorIndex] ?? colors[0]
          context.globalAlpha = alpha
          context.fillRect(left, top, width, height)
        }
        context.save()
        context.beginPath()
        context.rect(0, 0, mediaSize.width, mediaSize.height)
        context.clip()
        const heatmap = this.data.heatmap
        let cells = heatmap?.cells.filter(cell => cell.confirmedAt <= this.data.knownAt && cell.from <= this.data.knownAt) ?? []
        if (heatmap?.mode === 'depth') {
          const latest = cells.reduce((latest, cell) => Math.max(latest, cell.from), Number.NEGATIVE_INFINITY)
          cells = cells.filter(cell => cell.from === latest)
        }
        const largest = cells.reduce((largest, cell) => Math.max(largest, cell.value), 0)
        for (const cell of cells) {
          if (cell.value <= 0) continue
          const from = x(cell.from), to = x(Math.min(cell.to, this.data.knownAt))
          const band = priceBand(attachment.series, cell.lower, cell.upper, mediaSize.height)
          if (from === null || to === null || band === null) continue
          const left = Math.max(0, from), right = Math.min(mediaSize.width, Math.max(to, from + (heatmap?.mode === 'depth' ? 2 : 0)))
          if (right <= left) continue
          const [top, height] = band
          const width = right - left
          if (heatmap?.mode === 'footprint') {
            const middle = (from + to) / 2
            if (cell.buy > 0) paint(left, top, Math.min(right, middle) - left, height, 0, 0.12 + 0.75 * cell.buy / largest)
            if (cell.sell > 0) {
              paint(Math.max(left, middle), top, right - Math.max(left, middle), height, 1, 0.12 + 0.75 * cell.sell / largest)
            }
            if (width >= 36 && height >= 12) {
              context.globalAlpha = 1
              context.font = '9px Inter, system-ui, sans-serif'
              context.fillStyle = this.data.textColor
              const values = `${amountFormat.format(cell.buy)} × ${amountFormat.format(cell.sell)}`
              context.fillText(`${values}${heatmap.unit === null ? '' : ` ${heatmap.unit}`}`, left + 2, top + height / 2 + 3, width - 4)
            }
          } else paint(left, top, width, height, cell.colorIndex, 0.12 + 0.75 * cell.value / largest)
        }
        const profile = this.data.profile
        if (profile !== undefined && profile.observedAt <= this.data.knownAt) {
          const levels = profile.levels
          const largest = levels.reduce((largest, level) => Math.max(largest, level.value), 0)
          const widthLimit = Math.min(180, mediaSize.width / 4, Math.max(0, mediaSize.width - 16))
          for (const level of levels) {
            if (level.value <= 0 || widthLimit === 0) continue
            const band = priceBand(attachment.series, level.lower, level.upper, mediaSize.height)
            if (band === null) continue
            const [top, height] = band
            const width = widthLimit * level.value / largest, left = mediaSize.width - 8 - width
            const total = level.buy + level.sell
            if ((profile.kind === 'book' || profile.kind === 'volume') && total > 0 && !(profile.kind === 'volume' && level.colorIndex === 2)) {
              const buyWidth = width * level.buy / total
              paint(left, top, buyWidth, height, 0, 0.5)
              paint(left + buyWidth, top, width - buyWidth, height, 1, 0.5)
            } else paint(left, top, width, height, level.colorIndex, 0.5)
            if (width >= 36 && height >= 12) {
              context.globalAlpha = 1
              context.font = '9px Inter, system-ui, sans-serif'
              context.fillStyle = this.data.textColor
              context.fillText(`${amountFormat.format(level.value)}${profile.unit === null ? '' : ` ${profile.unit}`}`, left + 2, top + height / 2 + 3, width - 4)
            }
          }
        }
        context.restore()
      })
    },
  }
  private readonly views: readonly IPrimitivePaneView[] = [{ zOrder: () => 'bottom', renderer: () => this.renderer }]

  /**
   * 创建真实样本图元。
   * @param data - 真实样本、所属基础轴和显示偏好。
   */
  constructor(data: IndicatorFreePrimitiveData) { this.data = data }

  /**
   * 替换真实样本与历史截止时刻，重绘由原生图表调度。
   * @param data - 当前样本、基础轴和样式。
   */
  setData(data: IndicatorFreePrimitiveData): void { this.data = data; this.attachment?.requestUpdate() }
  /**
   * 挂载后读取所属主图的时间和价格坐标。
   * @param attachment - 主价格序列注入的坐标与重绘能力。
   */
  attached(attachment: SeriesAttachedParameter): void { this.attachment = attachment; attachment.requestUpdate() }
  /** 卸载后释放图表与重绘回调。 */
  detached(): void { this.attachment = undefined }
  /**
   * 返回稳定的原生图元视图。
   * @returns 主图背景中的真实样本视图。
   */
  paneViews(): readonly IPrimitivePaneView[] { return this.views }
}
