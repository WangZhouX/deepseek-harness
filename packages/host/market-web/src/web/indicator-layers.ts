/** 单图多窗格的指标投影与图例；只消费计算结果，不读取网络。 */
import type { MarketAmount, MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import {
  ColorType, HistogramSeries, LineSeries, TickMarkType, createSeriesMarkers,
  type IChartApi, type IPaneApi, type ISeriesApi, type ISeriesMarkersPluginApi,
  type LineData, type SeriesMarker, type Time, type UTCTimestamp,
} from 'lightweight-charts'
import type { IndicatorInstance, IndicatorKind, IndicatorPreferences, IndicatorResult, IndicatorSeries, IndicatorSummary } from '../indicators/types.ts'
import { indicatorDefinitions } from './indicator-catalog.ts'
import { IndicatorFreePrimitive } from './indicator-free-primitives.ts'
import { IndicatorLegendPrimitive, IndicatorOverlayPrimitive, IndicatorStructurePrimitive } from './indicator-primitives.ts'
import { indicatorText } from './locales/indicators.ts'
import { formatAmount } from './view.ts'

interface SeriesLayer {
  readonly api: ISeriesApi<'Line' | 'Histogram'>
  readonly continuations: ISeriesApi<'Line'>[]
  output: IndicatorSeries
  axisVersion: number
  colorKey: string
  knownAt: number | undefined
}
type IndicatorLayer = {
  readonly series: Map<string, SeriesLayer>
  primitive: IndicatorOverlayPrimitive | null
  free: IndicatorFreePrimitive | null
  instance: IndicatorInstance
  result: IndicatorResult | undefined
} & ({ readonly pane: IPaneApi<Time>; readonly legend: IndicatorLegendPrimitive } | { readonly pane: null; readonly legend: null })

const placements = new Map(indicatorDefinitions.map(definition => [definition.kind, definition.placement]))
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 })
const tickFormats: Record<TickMarkType, Intl.DateTimeFormatOptions> = {
  [TickMarkType.Year]: { year: 'numeric' },
  [TickMarkType.Month]: { month: 'short' },
  [TickMarkType.DayOfMonth]: { month: '2-digit', day: '2-digit' },
  [TickMarkType.Time]: { hour: '2-digit', minute: '2-digit' },
  [TickMarkType.TimeWithSeconds]: { hour: '2-digit', minute: '2-digit', second: '2-digit' },
}

function isRefitted(key: IndicatorSeries['key']): boolean { return key === 'regression' || key === 'poc' }

function timeInstant(time: Time): Date {
  return typeof time === 'number' ? new Date(time * 1000)
    : typeof time === 'string' ? new Date(`${time}T00:00:00Z`) : new Date(Date.UTC(time.year, time.month - 1, time.day))
}

function displayTime(time: Time, timezone: IndicatorPreferences['chart']['timezone']): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timezone === 'utc' ? { timeZone: 'UTC' } : {}),
  }).format(timeInstant(time))
}

function displayTick(time: Time, timezone: IndicatorPreferences['chart']['timezone'], type: TickMarkType): string {
  return new Intl.DateTimeFormat('zh-CN', {
    ...tickFormats[type], hourCycle: 'h23', ...(timezone === 'utc' ? { timeZone: 'UTC' } : {}),
  }).format(timeInstant(time))
}

function continuousLines(
  candles: readonly MarketCandle[], points: readonly LineData<UTCTimestamp>[], daily: boolean,
): LineData<UTCTimestamp>[][] {
  const byTime = new Map(points.map(point => [point.time, point]))
  const segments: LineData<UTCTimestamp>[][] = []
  let current: LineData<UTCTimestamp>[] = []
  let previousDay: number | undefined
  for (const candle of candles) {
    const day = Math.floor(candle.openTime / 86_400_000)
    if (daily && day !== previousDay) current = []
    previousDay = day
    const point = byTime.get(candle.openTime / 1000 as UTCTimestamp)
    if (point === undefined) current = []
    else {
      if (current.length === 0) segments.push(current)
      current.push(point)
    }
  }
  return segments
}

/** 所有指标图层共享基础蜡烛的时间轴；pane对象始终读取当前索引。 */
export class IndicatorLayers {
  private readonly layers = new Map<IndicatorKind, IndicatorLayer>()
  private readonly mainLegend = new IndicatorLegendPrimitive('', '#667085')
  private readonly mainPane: IPaneApi<Time>
  private candles: readonly MarketCandle[] = []
  private times = new Set<number>()
  private axisVersion = 0
  private ordered: readonly IndicatorLayer[] = []
  private preferences: IndicatorPreferences | undefined
  private crosshair: number | null = null
  private markerApi: ISeriesMarkersPluginApi<Time> | undefined
  private structurePanel: IndicatorStructurePrimitive | undefined

  constructor(
    private readonly chart: IChartApi,
    private readonly prices: ISeriesApi<'Candlestick'>,
    private readonly volume: { readonly unit: string; readonly kind: MarketAmount['kind'] },
  ) {
    this.mainPane = prices.getPane()
    this.mainPane.attachPrimitive(this.mainLegend)
  }

  /**
   * 更换基础轴时只重新过滤已计算点；不向图表注入预热或辅助来源时间。
   * @param candles - 按开盘时间升序排列的基础K线。
   */
  setCandles(candles: readonly MarketCandle[]): void {
    const changed = candles.length !== this.candles.length
      || candles.some((candle, index) => candle.openTime !== (this.candles.at(index) as MarketCandle).openTime)
    this.candles = candles
    if (changed) {
      this.times = new Set(candles.map(candle => candle.openTime))
      this.axisVersion++
      for (const layer of this.layers.values()) this.updateSeries(layer)
    }
    for (const layer of this.layers.values()) this.updatePrimitive(layer)
    this.updateMarkers()
    this.updateLegends()
  }

  /**
   * 隐藏与移除完全释放所属图层；样式更新复用已有曲线与pane。
   * @param results - 当前指标实例已经计算的数值、区间与源K线。
   * @param preferences - 已校验的指标顺序、可见性和图表样式。
   */
  setIndicators(results: readonly IndicatorResult[], preferences: IndicatorPreferences): void {
    this.preferences = preferences
    const visible = preferences.indicators.filter(instance => instance.visible)
    const desired = new Set(visible.map(instance => instance.kind))
    for (const [kind, layer] of this.layers) {
      if (!desired.has(kind)) { this.removeLayer(layer); this.layers.delete(kind) }
    }
    const byKind = new Map(results.map(result => [result.kind, result]))
    let paneIndex = 1
    this.ordered = visible.map((instance) => {
      const result = byKind.get(instance.kind)
      let layer = this.layers.get(instance.kind)
      if (layer === undefined) {
        const pane = (result?.placement ?? placements.get(instance.kind)) === 'pane' ? this.chart.addPane(true) : null
        const display = pane === null ? { pane, legend: null }
          : { pane, legend: new IndicatorLegendPrimitive('', preferences.chart.axisTextColor) }
        if (display.pane !== null) { display.pane.setStretchFactor(1); display.pane.attachPrimitive(display.legend) }
        const primitive = instance.kind === 'fvg' || instance.kind === 'higher-candles' || instance.kind === 'ichimoku' ? new IndicatorOverlayPrimitive({
          regions: [], candles: [], baseCandles: this.candles,
          colors: instance.kind === 'ichimoku' ? instance.colors.slice(5) : instance.colors,
          ...(instance.kind === 'ichimoku' ? { regionStyle: 'cloud' as const } : {}),
          lineWidth: instance.lineWidth, now: Date.now(),
        }) : null
        if (primitive !== null) this.prices.attachPrimitive(primitive)
        layer = { ...display, primitive, free: null, series: new Map(), instance, result }
        this.layers.set(instance.kind, layer)
      }
      layer.instance = instance
      layer.result = result
      if (layer.pane !== null) { layer.pane.moveTo(paneIndex); paneIndex++ }
      this.updateSeries(layer)
      this.updatePrimitive(layer)
      return layer
    })
    const style = preferences.chart
    this.chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: style.background }, textColor: style.axisTextColor, attributionLogo: true },
      grid: {
        vertLines: { color: style.gridColor, visible: style.showVerticalGrid },
        horzLines: { color: style.gridColor, visible: style.showHorizontalGrid },
      },
      crosshair: { vertLine: { color: style.crosshairColor }, horzLine: { color: style.crosshairColor } },
      localization: { timeFormatter: (time: Time) => displayTime(time, style.timezone) },
      timeScale: {
        tickMarkFormatter: (time: Time, type: TickMarkType) => displayTick(time, style.timezone, type), tickMarkMaxCharacterLength: 8,
      },
    })
    this.prices.applyOptions({
      upColor: style.upColor, downColor: style.downColor, wickUpColor: style.upColor, wickDownColor: style.downColor,
    })
    this.updateMarkers()
    this.updateLegends()
  }

  /**
   * null表示离开图表，图例恢复到最新可用值。
   * @param time - 十字线所在的开盘毫秒时间，离开图表时为null。
   */
  setCrosshair(time: number | null): void {
    this.crosshair = time
    const swing = this.layers.get('swing-volume-profile')
    if (swing !== undefined) this.updateSeries(swing)
    this.updateLegends()
  }

  /** 由所属CandleChart在移除画布前调用。 */
  dispose(): void {
    for (const layer of this.layers.values()) this.removeLayer(layer)
    this.layers.clear()
    this.markerApi?.detach()
    this.markerApi = undefined
    if (this.structurePanel !== undefined) this.mainPane.detachPrimitive(this.structurePanel)
    this.structurePanel = undefined
    this.mainPane.detachPrimitive(this.mainLegend)
  }

  private updateSeries(layer: IndicatorLayer): void {
    const result = layer.result
    const outputs = result?.series ?? []
    const colors = layer.instance.colors as readonly [string, ...string[]]
    const desired = new Set(outputs.map(output => output.key))
    for (const [key, current] of layer.series) {
      if (!desired.has(key as IndicatorSeries['key'])) { this.removeSeries(current); layer.series.delete(key) }
    }
    for (const output of outputs) {
      const knownAt = isRefitted(output.key) ? this.knownAt() : undefined
      const unit = output.key === 'squeeze-state' ? null : result?.unit ?? null
      const color = colors[output.colorIndex] ?? colors[0]
      const options = {
        color, lineWidth: layer.instance.lineWidth, title: indicatorText.series[output.key],
        lastValueVisible: false, priceLineVisible: false,
        ...(output.type === 'points' ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 } : {}),
        priceFormat: { type: 'custom' as const, minMove: 0.00000001, formatter: (value: number) => layer.instance.kind === 'volume'
          ? formatAmount({ value, unit: this.volume.unit, kind: this.volume.kind }) : `${numberFormat.format(value)}${unit === null ? '' : ` ${unit}`}` },
      }
      let current = layer.series.get(output.key)
      if (current === undefined) {
        const paneIndex = layer.pane?.paneIndex() ?? 0
        const api = output.type === 'histogram' ? this.chart.addSeries(HistogramSeries, options, paneIndex)
          : this.chart.addSeries(LineSeries, options, paneIndex)
        current = { api, continuations: [], output, axisVersion: -1, colorKey: '', knownAt: undefined }
        layer.series.set(output.key, current)
      } else current.api.applyOptions(options)
      for (const continuation of current.continuations) continuation.applyOptions(options)
      const colored = output.type === 'histogram' || output.points.some(point => point.colorIndex !== undefined)
      const colorKey = colored ? layer.instance.colors.join(',') : ''
      if (current.output.points !== output.points || current.axisVersion !== this.axisVersion
        || current.colorKey !== colorKey || current.knownAt !== knownAt) {
        const projected = output.points.filter(point => this.times.has(point.openTime)
          && (knownAt === undefined || point.confirmedAt <= knownAt)).map((point) => {
          const colorIndex = point.colorIndex ?? (point.value < 0 ? output.negativeColorIndex ?? output.colorIndex : output.colorIndex)
          return {
            time: point.openTime / 1000 as UTCTimestamp, value: point.value,
            ...(output.type === 'histogram' || point.colorIndex !== undefined ? { color: colors[colorIndex] ?? colors[0] } : {}),
          }
        })
        if (output.type !== 'line') current.api.setData(projected)
        else {
          // LW会剔除Whitespace后连接全部有效点，因此每个连续段必须由独立series绘制。
          const segments = continuousLines(this.candles, projected, output.key === 'cvd')
          const first = new Map((segments[0] ?? []).map(point => [point.time, point]))
          current.api.setData(this.candles.map((candle) => {
            const time = candle.openTime / 1000 as UTCTimestamp
            return first.get(time) ?? { time }
          }))
          const additional = segments.slice(1)
          for (const removed of current.continuations.splice(additional.length)) this.chart.removeSeries(removed)
          for (const [index, segment] of additional.entries()) {
            let continuation = current.continuations[index]
            if (continuation === undefined) {
              continuation = this.chart.addSeries(LineSeries, options, layer.pane?.paneIndex() ?? 0)
              current.continuations.push(continuation)
            }
            continuation.setData(segment)
          }
        }
        current.axisVersion = this.axisVersion
        current.colorKey = colorKey
        current.knownAt = knownAt
      }
      current.output = output
    }
  }

  private updatePrimitive(layer: IndicatorLayer): void {
    const keep = ['fvg', 'higher-candles', 'ichimoku'].includes(layer.instance.kind)
      || (layer.result?.segments?.length ?? 0) > 0 || (layer.result?.zones?.length ?? 0) > 0
    if (!keep) {
      if (layer.primitive !== null) this.prices.detachPrimitive(layer.primitive)
      layer.primitive = null
      return
    }
    const latest = this.candles.at(-1)
    const data = {
      regions: layer.result?.regions ?? [], candles: layer.result?.candles ?? [], baseCandles: this.candles,
      segments: (layer.result?.segments ?? []).map(segment => ({ ...segment, text: indicatorText.annotations[segment.labelKey] })),
      zones: (layer.result?.zones ?? []).map(zone => ({ ...zone, text: indicatorText.annotations[zone.kind] })),
      colors: layer.instance.kind === 'ichimoku' ? layer.instance.colors.slice(5) : layer.instance.colors,
      ...(layer.instance.kind === 'ichimoku' ? { regionStyle: 'cloud' as const } : {}),
      lineWidth: layer.instance.lineWidth, now: latest === undefined ? Date.now() : Math.min(Date.now(), latest.closeTime + 1),
    }
    if (layer.primitive === null) {
      layer.primitive = new IndicatorOverlayPrimitive(data)
      this.prices.attachPrimitive(layer.primitive)
    } else layer.primitive.setData(data)
  }

  private updateMarkers(): void {
    const latest = this.candles.at(-1)
    const cutoff = latest === undefined ? 0 : Math.min(Date.now(), latest.closeTime + 1)
    const markers: SeriesMarker<UTCTimestamp>[] = this.ordered.flatMap((layer) => {
      const colors = layer.instance.colors as readonly [string, ...string[]]
      const visible = (layer.result?.markers ?? []).filter(marker => this.times.has(marker.openTime) && marker.confirmedAt <= cutoff)
      return visible.map(marker => ({
        id: `${layer.instance.kind}:${marker.id}`, time: marker.openTime / 1000 as UTCTimestamp, price: marker.value,
        position: marker.direction === 'up' ? 'atPriceBottom' as const
          : marker.direction === 'down' ? 'atPriceTop' as const : 'atPriceMiddle' as const,
        shape: marker.direction === 'up' ? 'arrowUp' as const
          : marker.direction === 'down' ? 'arrowDown' as const : 'circle' as const,
        color: colors[marker.colorIndex] ?? colors[0], text: indicatorText.annotations[marker.labelKey],
      }))
    }).sort((left, right) => left.time - right.time)
    if (markers.length === 0) {
      this.markerApi?.detach()
      this.markerApi = undefined
    } else if (this.markerApi === undefined) this.markerApi = createSeriesMarkers(this.prices, markers, { autoScale: false, zOrder: 'aboveSeries' })
    else this.markerApi.setMarkers(markers)
  }

  private updateFree(layer: IndicatorLayer, preferences: IndicatorPreferences): void {
    const result = layer.result
    if ((result?.heatmap?.cells.length ?? 0) === 0 && (result?.profile?.levels.length ?? 0) === 0) {
      if (layer.free !== null) this.prices.detachPrimitive(layer.free)
      layer.free = null
      return
    }
    const data = {
      heatmap: result?.heatmap, profile: result?.profile, candles: this.candles, colors: layer.instance.colors,
      textColor: preferences.chart.axisTextColor, knownAt: this.knownAt(),
    }
    if (layer.free === null) {
      layer.free = new IndicatorFreePrimitive(data)
      this.prices.attachPrimitive(layer.free)
    } else layer.free.setData(data)
  }

  private updateStructure(preferences: IndicatorPreferences): void {
    const layer = this.ordered.find(layer => layer.instance.kind === 'multi-timeframe-structure')
    const structure = layer?.result?.structure
    if (layer === undefined || structure === undefined) {
      if (this.structurePanel !== undefined) this.mainPane.detachPrimitive(this.structurePanel)
      this.structurePanel = undefined
      return
    }
    const time = this.crosshair ?? this.candles.at(-1)?.openTime
    const candle = this.candles.find(candle => candle.openTime === time)
    const cutoff = candle === undefined ? 0 : Math.min(Date.now(), candle.closeTime + 1)
    const colors = layer.instance.colors as readonly [string, ...string[]]
    const textColor = preferences.chart.axisTextColor
    const rows = [{ text: indicatorText.names['multi-timeframe-structure'], color: textColor }, ...structure.map((row) => {
      const point = row.points.find(point => point.openTime === time && point.confirmedAt <= cutoff)
      const status = row.status === 'ready' && point === undefined ? 'warming' : row.status
      const trend = status === 'ready' ? point?.trend : undefined
      const text = trend === undefined ? indicatorText.statuses[status] : trend === 'neutral' ? indicatorText.ui.neutral : indicatorText.directions[trend]
      const color = trend === undefined ? textColor : colors[trend === 'up' ? 0 : trend === 'down' ? 1 : 2] ?? colors[0]
      return { text: `${indicatorText.ui.periods[row.interval] ?? row.interval} · ${text}`, color }
    })]
    if (this.structurePanel === undefined) {
      this.structurePanel = new IndicatorStructurePrimitive(rows, preferences.chart.background)
      this.mainPane.attachPrimitive(this.structurePanel)
    } else this.structurePanel.setRows(rows, preferences.chart.background)
  }

  private removeLayer(layer: IndicatorLayer): void {
    for (const series of layer.series.values()) this.removeSeries(series)
    if (layer.primitive !== null) this.prices.detachPrimitive(layer.primitive)
    if (layer.free !== null) this.prices.detachPrimitive(layer.free)
    if (layer.pane !== null) {
      layer.pane.detachPrimitive(layer.legend)
      this.chart.removePane(layer.pane.paneIndex())
    }
  }

  private removeSeries(series: SeriesLayer): void {
    for (const continuation of series.continuations) this.chart.removeSeries(continuation)
    this.chart.removeSeries(series.api)
  }

  private knownAt(): number {
    if (this.crosshair === null) return Date.now()
    const candle = this.candles.find(candle => candle.openTime === this.crosshair)
    return candle === undefined ? 0 : Math.min(Date.now(), candle.closeTime + 1)
  }

  private legendText(layer: IndicatorLayer): string {
    const parameters = Object.values(layer.instance.parameters).join('/')
    const title = `${indicatorText.names[layer.instance.kind]}${parameters === '' ? '' : ` (${parameters})`}`
    const result = layer.result
    if (result === undefined) return `${title} · ${indicatorText.ui.waiting}`
    const details = [indicatorText.statuses[result.status]] as string[]
    if (result.reason !== null) details.push(indicatorText.reasons[result.reason])
    const time = this.crosshair ?? this.candles.at(-1)?.openTime
    const candle = this.candles.find(candle => candle.openTime === time)
    const cutoff = candle === undefined ? 0 : Math.min(Date.now(), candle.closeTime + 1)
    const knownAt = this.knownAt()
    const summaries = new Map<IndicatorSummary['key'], IndicatorSummary>()
    for (const summary of result.summaries ?? []) {
      if (summary.observedAt > knownAt) continue
      const previous = summaries.get(summary.key)
      if (previous === undefined || previous.observedAt <= summary.observedAt) summaries.set(summary.key, summary)
    }
    for (const summary of summaries.values()) {
      details.push(`${indicatorText.series[summary.key]} ${numberFormat.format(summary.value)}${summary.unit === null ? '' : ` ${summary.unit}`}`)
    }
    for (const series of result.series) {
      const point = time === undefined ? undefined : series.points.find(point => point.openTime === time
        && (!isRefitted(series.key) || point.confirmedAt <= knownAt))
      const unit = series.key === 'squeeze-state' ? null : result.unit
      details.push(`${indicatorText.series[series.key]} ${point === undefined ? '—' : numberFormat.format(point.value)}${unit === null ? '' : ` ${unit}`}${point !== undefined && point.confirmedAt > Date.now() ? ` ${indicatorText.provisional}` : ''}`)
    }
    const direction = time === undefined ? undefined : result.directions.filter(point => point.openTime <= time).at(-1)
    if (direction !== undefined) details.push(`${indicatorText.directions[direction.value]}${direction.confirmedAt > Date.now() ? ` ${indicatorText.provisional}` : ''}`)
    const overlay = time === undefined ? undefined
      : result.candles.find(({ candle }) => candle.openTime <= time && candle.closeTime >= time)
    if (overlay !== undefined) details.push(`${indicatorText.ui.open} ${numberFormat.format(overlay.candle.open)} ${indicatorText.ui.high} ${numberFormat.format(overlay.candle.high)} ${indicatorText.ui.low} ${numberFormat.format(overlay.candle.low)} ${indicatorText.ui.closePrice} ${numberFormat.format(overlay.candle.close)} ${overlay.confirmedAt > Date.now() ? indicatorText.provisional : indicatorText.confirmed}`)
    const region = this.crosshair === null ? result.regions.at(-1) : undefined
    if (region !== undefined) {
      details.push(`${numberFormat.format(region.lower)}–${numberFormat.format(region.upper)}${layer.instance.kind === 'ichimoku' ? '' : ` ${indicatorText.ui.regionStatuses[region.status]}`}`)
      details.push(`${region.confirmedAt > Date.now() ? indicatorText.provisional : indicatorText.confirmed} ${new Date(region.confirmedAt).toISOString()}`)
    }
    if (candle !== undefined) {
      const events = [...(result.markers ?? []), ...(result.segments ?? [])]
        .filter(event => event.confirmedAt > candle.openTime && event.confirmedAt <= cutoff)
      for (const annotation of new Set(events.map(event => `${indicatorText.annotations[event.labelKey]} ${indicatorText.confirmed} ${new Date(event.confirmedAt).toISOString()}`))) details.push(annotation)
      const zones = (result.zones ?? []).filter(zone => zone.confirmedAt <= cutoff && zone.from <= candle.openTime)
      const zone = zones.filter(zone => zone.to >= candle.openTime).at(-1) ?? (this.crosshair === null ? zones.at(-1) : undefined)
      if (zone !== undefined) {
        const status = zone.status === 'invalidated' && zone.to <= cutoff ? 'invalidated' : 'active'
        details.push(`${indicatorText.annotations[zone.kind]} ${numberFormat.format(zone.lower)}–${numberFormat.format(zone.upper)} ${indicatorText.ui.zoneStatuses[status]}`)
        if (zone.updatedAt <= cutoff) details.push(`${indicatorText.ui.strength} ${zone.strength}`)
      }
    }
    if (result.anchorTime !== null) details.push(`${indicatorText.ui.anchor} ${new Date(result.anchorTime).toISOString()}`)
    return `${title} · ${details.join(' · ')}`
  }

  private updateLegends(): void {
    if (this.preferences === undefined) return
    const color = this.preferences.chart.axisTextColor
    this.mainLegend.setText(this.ordered.filter(layer => layer.pane === null).map(layer => this.legendText(layer)).join('\n'), color)
    for (const layer of this.ordered) layer.legend?.setText(this.legendText(layer), color)
    for (const layer of this.ordered) this.updateFree(layer, this.preferences)
    this.updateStructure(this.preferences)
  }
}
