/** 共享时间轴的蜡烛与成交量图适配。 */
import type { MarketAmount, MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import {
  CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries,
  type CandlestickData, type HistogramData, type LogicalRange, type MouseEventParams, type UTCTimestamp,
} from 'lightweight-charts'
import type { IndicatorPreferences, IndicatorResult } from '../indicators/types.ts'
import { IndicatorLayers } from './indicator-layers.ts'
import { formatAmount } from './view.ts'

const rising = '#109e7c'
const falling = '#e84d64'

function priceData(candle: MarketCandle): CandlestickData<UTCTimestamp> {
  return { time: candle.openTime / 1000 as UTCTimestamp, open: candle.open, high: candle.high, low: candle.low, close: candle.close }
}

function volumeData(candle: MarketCandle): HistogramData<UTCTimestamp> {
  return { time: candle.openTime / 1000 as UTCTimestamp, value: candle.volume.value, color: candle.close >= candle.open ? rising : falling }
}

function sameCandle(left: MarketCandle | undefined, right: MarketCandle): boolean {
  return left !== undefined && left.openTime === right.openTime && left.open === right.open
    && left.high === right.high && left.low === right.low && left.close === right.close && left.volume.value === right.volume.value
}

function pricePrecision(candles: readonly MarketCandle[]): number {
  let precision = 2
  for (const candle of candles) {
    for (const value of [candle.open, candle.high, candle.low, candle.close]) {
      const number = String(value)
      const exponentIndex = number.indexOf('e')
      const exponent = exponentIndex < 0 ? 0 : Number(number.slice(exponentIndex + 1))
      const coefficient = exponentIndex < 0 ? number : number.slice(0, exponentIndex)
      const pointIndex = coefficient.indexOf('.')
      const decimals = pointIndex < 0 ? 0 : coefficient.length - pointIndex - 1
      precision = Math.max(precision, decimals - exponent)
    }
  }
  return precision
}

function visibleShift(
  previous: readonly MarketCandle[], next: readonly MarketCandle[], range: LogicalRange, followLatest: boolean,
): number {
  if (followLatest && range.to >= previous.length - 1) return next.length - previous.length
  const anchorIndex = Math.max(0, Math.min(previous.length - 1, Math.floor(range.from)))
  const anchorTime = previous[anchorIndex]?.openTime
  const nextIndex = next.findIndex(candle => candle.openTime === anchorTime)
  if (nextIndex >= 0) return nextIndex - anchorIndex
  const retainedFirst = previous.findIndex(candle => candle.openTime === next[0]?.openTime)
  return retainedFirst < 0 ? 0 : -retainedFirst
}

/** 页面持有的图表操作；完整数据由页面排序和去重。 */
export interface CandleChart {
  /** 设置已计算指标和显示偏好；首次调用后成交量完全由指标实例管理。 */
  setIndicators(results: readonly IndicatorResult[], preferences: IndicatorPreferences): void
  /**
   * 设置完整数据；历史更新保持可视范围，最新更新保留用户缩放。
   * @param candles - 开盘时间升序且已去重的全部蜡烛。
   * @param mode - 初始展示、历史前插或最新行情更新。
   */
  setCandles(candles: readonly MarketCandle[], mode: 'initial' | 'history' | 'latest'): void
  /** 将共享时间轴滚动至最新蜡烛。 */
  scrollToLatest(): void
  /** 按容器当前尺寸调整画布。 */
  resize(): void
  /** 释放观察器、图表订阅与画布；可重复调用。 */
  dispose(): void
}

/**
 * 在容器内创建双窗格行情图。
 * @param container - 页面拥有的图表容器。
 * @param config - 价格资产和成交量原始单位。
 * @param callbacks - 历史请求与已知蜡烛的十字线通知。
 * @returns 页面负责释放的图表操作。
 */
export function mountCandleChart(
  container: HTMLElement,
  config: { readonly quoteAsset: string; readonly volumeUnit: string; readonly volumeKind: MarketAmount['kind'] },
  callbacks: { readonly onHistory: () => void; readonly onCrosshair: (candle: MarketCandle | null) => void },
): CandleChart {
  const chart = createChart(container, {
    width: container.clientWidth, height: container.clientHeight,
    layout: {
      background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#667085',
      fontFamily: 'Inter, system-ui, sans-serif', fontSize: 11, attributionLogo: true,
      panes: { separatorColor: '#e9edf3', separatorHoverColor: '#dce3ed', enableResize: true },
    },
    grid: { vertLines: { color: '#f0f2f6' }, horzLines: { color: '#f0f2f6' } },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: '#e9edf3', minimumWidth: 84 },
    timeScale: { borderColor: '#e9edf3', timeVisible: true, secondsVisible: false, rightOffset: 6 },
    localization: { locale: 'zh-CN', dateFormat: 'yyyy-MM-dd' },
  })
  const prices = chart.addSeries(CandlestickSeries, {
    upColor: rising, downColor: falling, wickUpColor: rising, wickDownColor: falling,
    borderVisible: false, title: config.quoteAsset,
  }, 0)
  const volumes = chart.addSeries(HistogramSeries, {
    priceFormat: {
      type: 'custom', minMove: 0.00000001,
      formatter: (value: number) => formatAmount({ value, unit: config.volumeUnit, kind: config.volumeKind }),
    },
    lastValueVisible: false, priceLineVisible: false,
  }, 1)
  chart.panes().forEach((pane, index) => { pane.setStretchFactor(index === 0 ? 3 : 1) })
  const timeScale = chart.timeScale()
  let candles: readonly MarketCandle[] = []
  let byTime = new Map<number, MarketCandle>()
  let precision = -1
  let disposed = false
  let settingData = false
  let previousFrom: number | null = null
  let requestedFirst: number | undefined
  let indicators: IndicatorLayers | undefined

  const onRange = (range: LogicalRange | null): void => {
    if (disposed || settingData || range === null || candles.length === 0) return
    const movingLeft = previousFrom !== null && range.from < previousFrom
    previousFrom = range.from
    if (range.from > 20) {
      requestedFirst = undefined
      return
    }
    const first = candles[0]?.openTime
    // 只响应用户向左移动，初始展示及历史恢复不会连锁加载全部历史。
    if (movingLeft && first !== requestedFirst) {
      requestedFirst = first
      callbacks.onHistory()
    }
  }
  const onCrosshair = (event: MouseEventParams): void => {
    if (disposed) return
    callbacks.onCrosshair(typeof event.time === 'number' ? byTime.get(event.time) ?? null : null)
    indicators?.setCrosshair(typeof event.time === 'number' ? event.time * 1000 : null)
  }
  const resize = (): void => {
    if (!disposed) chart.resize(container.clientWidth, container.clientHeight)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(container)
  timeScale.subscribeVisibleLogicalRangeChange(onRange)
  chart.subscribeCrosshairMove(onCrosshair)

  return {
    setIndicators(results, preferences) {
      if (disposed) return
      const range = timeScale.getVisibleLogicalRange()
      settingData = true
      try {
        if (indicators === undefined) {
          chart.removeSeries(volumes)
          indicators = new IndicatorLayers(chart, prices, { unit: config.volumeUnit, kind: config.volumeKind })
          indicators.setCandles(candles)
        }
        indicators.setIndicators(results, preferences)
        if (range !== null) timeScale.setVisibleLogicalRange(range)
      } finally { settingData = false }
    },
    setCandles(next, mode) {
      if (disposed) return
      const previous = candles
      const range = timeScale.getVisibleLogicalRange()
      candles = next
      byTime = new Map(next.map(candle => [candle.openTime / 1000, candle]))
      const nextPrecision = pricePrecision(next)
      settingData = true
      try {
        indicators?.setCandles(next)
        if (precision !== nextPrecision) {
          precision = nextPrecision
          prices.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } })
        }
        if (mode === 'latest' && previous.length > 0 && next.length >= previous.length) {
          const changedAt = next.findIndex((candle, index) => !sameCandle(previous[index], candle))
          if (changedAt === -1) return
          if (changedAt >= previous.length - 1) {
            for (const candle of next.slice(changedAt)) {
              prices.update(priceData(candle))
              if (indicators === undefined) volumes.update(volumeData(candle))
            }
            return
          }
        }
        prices.setData(next.map(priceData))
        if (indicators === undefined) volumes.setData(next.map(volumeData))
        if (mode === 'initial') {
          requestedFirst = undefined
          if (next.length > 0) {
            const visible = { from: Math.max(0, next.length - 100), to: next.length + 5 }
            previousFrom = visible.from
            timeScale.setVisibleLogicalRange(visible)
          }
        } else if (range !== null) {
          // 以可视蜡烛的时间恢复位置，容量裁剪与缺口回填均可能改变逻辑索引。
          const shift = visibleShift(previous, next, range, mode === 'latest')
          const visible = { from: range.from + shift, to: range.to + shift }
          previousFrom = visible.from
          timeScale.setVisibleLogicalRange(visible)
        }
      } finally {
        settingData = false
      }
    },
    scrollToLatest() { if (!disposed) timeScale.scrollToRealTime() },
    resize,
    dispose() {
      if (disposed) return
      disposed = true
      observer.disconnect()
      timeScale.unsubscribeVisibleLogicalRangeChange(onRange)
      chart.unsubscribeCrosshairMove(onCrosshair)
      indicators?.dispose()
      chart.remove()
    },
  }
}
