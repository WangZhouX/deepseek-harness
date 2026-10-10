// @vitest-environment jsdom
/** 只替换外部画布库，验证行情投影、视图保持与图表资源释放。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { mountCandleChart, type CandleChart } from '../src/web/candle-chart.ts'

interface Range { from: number; to: number }
interface PricePoint { time: number; open: number; high: number; low: number; close: number }
interface VolumePoint { time: number; value: number; color: string }

const library = vi.hoisted(() => {
  const candles = {
    setData: vi.fn<(data: readonly PricePoint[]) => void>(), update: vi.fn<(point: PricePoint) => void>(), applyOptions: vi.fn(),
  }
  const volumes = {
    setData: vi.fn<(data: readonly VolumePoint[]) => void>(), update: vi.fn<(point: VolumePoint) => void>(), applyOptions: vi.fn(),
  }
  let range: Range | null = null
  let onRange: ((value: Range | null) => void) | undefined
  let onCrosshair: ((event: { time?: number | string | { year: number; month: number; day: number } }) => void) | undefined
  let onResize: (() => void) | undefined
  const timeScale = {
    getVisibleLogicalRange: vi.fn(() => range),
    setVisibleLogicalRange: vi.fn((value: Range) => { range = value; onRange?.(value) }),
    scrollToRealTime: vi.fn(),
    subscribeVisibleLogicalRangeChange: vi.fn((listener: (value: Range | null) => void) => { onRange = listener }),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
  }
  const panes = [{ setStretchFactor: vi.fn() }, { setStretchFactor: vi.fn() }]
  const chart = {
    addSeries: vi.fn((type: string, _options: Record<string, unknown>, _pane?: number) => type === 'candles' ? candles : volumes),
    timeScale: vi.fn(() => timeScale),
    panes: vi.fn(() => panes),
    resize: vi.fn(), remove: vi.fn(),
    subscribeCrosshairMove: vi.fn((listener: typeof onCrosshair) => { onCrosshair = listener }),
    unsubscribeCrosshairMove: vi.fn(),
  }
  const createChart = vi.fn((_container: HTMLElement, _options: Record<string, unknown>) => chart)
  const observer = { observe: vi.fn(), disconnect: vi.fn() }
  class ResizeObserver {
    constructor(callback: () => void) { onResize = callback }
    observe = observer.observe
    disconnect = observer.disconnect
  }
  return {
    candles, volumes, chart, createChart, panes, timeScale, observer, ResizeObserver,
    emitRange(value: Range | null) { range = value; onRange?.(value) },
    emitCrosshair(event: Parameters<NonNullable<typeof onCrosshair>>[0]) { onCrosshair?.(event) },
    emitResize() { onResize?.() },
    reset() { range = null; onRange = undefined; onCrosshair = undefined; onResize = undefined },
  }
})

vi.mock('lightweight-charts', async importOriginal => ({
  TickMarkType: (await importOriginal<typeof import('lightweight-charts')>()).TickMarkType,
  createChart: library.createChart, CandlestickSeries: 'candles', HistogramSeries: 'volumes',
  ColorType: { Solid: 'solid' }, CrosshairMode: { Normal: 0 },
}))

const epoch = 1_700_000_000_000
function candle(index: number, changes: Partial<MarketCandle> = {}): MarketCandle {
  return {
    openTime: epoch + index * 60_000, closeTime: epoch + (index + 1) * 60_000 - 1,
    open: 1, high: 3, low: 0.5, close: 2,
    volume: { value: index + 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null,
    ...changes,
  }
}
const rows = (start: number, count: number): MarketCandle[] => Array.from({ length: count }, (_, index) => candle(start + index))
const config = { quoteAsset: 'USDT', volumeUnit: 'BTC', volumeKind: 'base-asset' } as const
let chart: CandleChart | undefined
let container: HTMLDivElement
let onHistory: ReturnType<typeof vi.fn<() => void>>
let onCrosshair: ReturnType<typeof vi.fn<(value: MarketCandle | null) => void>>

beforeEach(() => {
  vi.clearAllMocks()
  library.reset()
  vi.stubGlobal('ResizeObserver', library.ResizeObserver)
  container = document.createElement('div')
  Object.defineProperties(container, { clientWidth: { value: 960, configurable: true }, clientHeight: { value: 600, configurable: true } })
  document.body.append(container)
  onHistory = vi.fn()
  onCrosshair = vi.fn()
})

afterEach(() => {
  chart?.dispose()
  chart = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function mount(overrides: Partial<typeof config> = {}): CandleChart {
  chart = mountCandleChart(container, { ...config, ...overrides }, { onHistory, onCrosshair })
  return chart
}

describe('独立 K 线图适配', () => {
  it('创建浅色共享时间轴双窗格并保留 TradingView 标记', () => {
    mount()
    expect(library.createChart.mock.calls[0]?.[0]).toBe(container)
    expect(library.createChart.mock.calls[0]?.[1]).toMatchObject({
      width: 960, height: 600,
      layout: { background: { type: 'solid', color: '#ffffff' }, attributionLogo: true },
      crosshair: { mode: 0 },
      timeScale: { timeVisible: true, secondsVisible: false },
    })
    expect(library.chart.addSeries).toHaveBeenCalledWith('candles', expect.objectContaining({
      upColor: '#109e7c', downColor: '#e84d64', title: 'USDT',
    }), 0)
    expect(library.chart.addSeries).toHaveBeenCalledWith('volumes', expect.any(Object), 1)
    expect(library.panes[0]?.setStretchFactor).toHaveBeenCalledWith(3)
    expect(library.panes[1]?.setStretchFactor).toHaveBeenCalledWith(1)
    expect(library.observer.observe).toHaveBeenCalledWith(container)
  })

  it('毫秒转为 UTC 秒，涨跌量柱使用原始成交量并初始显示最近一百根', () => {
    mount().setCandles(rows(0, 150), 'initial')
    expect(library.candles.setData.mock.calls[0]?.[0]?.[0]).toEqual({ time: epoch / 1000, open: 1, high: 3, low: 0.5, close: 2 })
    expect(library.volumes.setData.mock.calls[0]?.[0]?.[0]).toEqual({ time: epoch / 1000, value: 10, color: '#109e7c' })
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 50, to: 155 })
    expect(onHistory).not.toHaveBeenCalled()
    chart?.setCandles([candle(0, { close: 0.75 }), candle(1, { close: 1 })], 'initial')
    expect(library.volumes.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 10, color: '#e84d64' },
      { time: epoch / 1000 + 60, value: 11, color: '#109e7c' },
    ])
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 7 })
  })

  it('价格精度覆盖低价币、小数和科学计数法，并保留数量单位', () => {
    mount().setCandles([candle(0, { open: 0.00000012, high: 0.0000002, low: 1e-8, close: 1.234e-7 })], 'initial')
    expect(library.candles.applyOptions).toHaveBeenLastCalledWith({ priceFormat: { type: 'price', precision: 10, minMove: 1e-10 } })
    const options = library.chart.addSeries.mock.calls.find(call => call[0] === 'volumes')?.[1]
    const format = options?.priceFormat as { formatter: (value: number) => string }
    expect(format.formatter(12.5)).toBe('12.5 BTC')
    chart?.setCandles([candle(0, { high: 1e21 })], 'initial')
    expect(library.candles.applyOptions).toHaveBeenLastCalledWith({ priceFormat: { type: 'price', precision: 2, minMove: 0.01 } })
  })

  it('币本位成交量按张数显示，不混用基础币或计价币', () => {
    chart = mountCandleChart(container, { quoteAsset: 'USD', volumeUnit: 'contracts', volumeKind: 'contracts' }, { onHistory, onCrosshair })
    const options = library.chart.addSeries.mock.calls.find(call => call[0] === 'volumes')?.[1]
    const format = options?.priceFormat as { formatter: (value: number) => string }
    expect(format.formatter(1234)).toBe('1,234 张')
  })

  it('历史前插按新增位置平移可视范围，保留用户缩放', () => {
    mount().setCandles(rows(100, 100), 'initial')
    library.emitRange({ from: 10.5, to: 55.5 })
    onHistory.mockClear()
    chart?.setCandles(rows(50, 150), 'history')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 60.5, to: 105.5 })
    expect(onHistory).not.toHaveBeenCalled()
  })

  it('轮询只更新变化的末根及追加数据，相同响应不重绘', () => {
    const initial = rows(0, 3)
    mount().setCandles(initial, 'initial')
    library.emitRange({ from: -3, to: 4 })
    const tail = candle(2, { high: 4, close: 3, volume: { value: 20, unit: 'BTC', kind: 'base-asset' } })
    chart?.setCandles([candle(0), candle(1), tail, candle(3)], 'latest')
    expect(library.candles.setData).toHaveBeenCalledTimes(1)
    expect(library.candles.update.mock.calls.map(call => call[0])).toEqual([
      { time: tail.openTime / 1000, open: 1, high: 4, low: 0.5, close: 3 },
      { time: candle(3).openTime / 1000, open: 1, high: 3, low: 0.5, close: 2 },
    ])
    expect(library.volumes.update).toHaveBeenCalledTimes(2)
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenCalledTimes(1)
    chart?.setCandles([candle(0), candle(1), tail, candle(3)], 'latest')
    expect(library.candles.update).toHaveBeenCalledTimes(2)
    expect(library.candles.setData).toHaveBeenCalledTimes(1)
    chart?.setCandles([candle(0), candle(1), tail, candle(3), candle(4)], 'latest')
    expect(library.candles.update).toHaveBeenCalledTimes(3)
  })

  it('补齐旧缺口或历史蜡烛变更时重投影数据，保持缩放并跟随尾部', () => {
    mount().setCandles([candle(0), candle(2), candle(3)], 'initial')
    library.emitRange({ from: 0.25, to: 2.75 })
    chart?.setCandles(rows(0, 4), 'latest')
    expect(library.candles.setData).toHaveBeenCalledTimes(2)
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 1.25, to: 3.75 })
    chart?.setCandles([candle(0, { low: 0.25 }), candle(1), candle(2), candle(3)], 'latest')
    expect(library.candles.setData).toHaveBeenCalledTimes(3)
    chart?.setCandles(rows(0, 2), 'latest')
    expect(library.candles.setData).toHaveBeenCalledTimes(4)
  })

  it('最新数据裁剪头部时，用户浏览的历史开盘时间保持原位', () => {
    mount().setCandles(rows(100, 500), 'initial')
    library.emitRange({ from: 50.5, to: 100.5 })
    chart?.setCandles(rows(101, 500), 'latest')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 49.5, to: 99.5 })
  })

  it('可视首根被容量裁剪后，仍保留其余可见蜡烛的位置', () => {
    mount().setCandles(rows(100, 500), 'initial')
    library.emitRange({ from: 0, to: 50 })
    chart?.setCandles(rows(101, 500), 'latest')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: -1, to: 49 })
  })

  it('视图已覆盖最新蜡烛时，裁剪及扩容后继续跟随尾部', () => {
    mount().setCandles(rows(100, 500), 'initial')
    chart?.setCandles(rows(101, 500), 'latest')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 400, to: 505 })
    chart?.setCandles(rows(102, 501), 'latest')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 401, to: 506 })
  })

  it('历史视图之前的断线缺口补齐后，按可视蜡烛时间而非数组位置恢复', () => {
    mount().setCandles([candle(0), ...rows(2, 5)], 'initial')
    library.emitRange({ from: 2.25, to: 4.75 })
    chart?.setCandles(rows(0, 7), 'latest')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 3.25, to: 5.75 })
  })

  it('仅用户向左移动接近首根时请求历史，重复范围和初始通知不请求', () => {
    mount()
    library.emitRange({ from: 1, to: 100 })
    chart?.setCandles(rows(100, 150), 'initial')
    library.emitRange({ from: 50, to: 155 })
    library.emitRange(null)
    library.emitRange({ from: 25, to: 130 })
    expect(onHistory).not.toHaveBeenCalled()
    library.emitRange({ from: 15, to: 120 })
    expect(onHistory).toHaveBeenCalledTimes(1)
    library.emitRange({ from: 10, to: 115 })
    expect(onHistory).toHaveBeenCalledTimes(1)
    chart?.setCandles(rows(50, 200), 'history')
    expect(onHistory).toHaveBeenCalledTimes(1)
    library.emitRange({ from: 5, to: 110 })
    expect(onHistory).toHaveBeenCalledTimes(2)
    library.emitRange({ from: 60, to: 165 })
    library.emitRange({ from: 10, to: 115 })
    expect(onHistory).toHaveBeenCalledTimes(3)
  })

  it('空数据与缺失可视范围无需恢复，后续数据仍能初始化', () => {
    mount().setCandles([], 'initial')
    expect(library.candles.setData).toHaveBeenCalledWith([])
    expect(library.timeScale.setVisibleLogicalRange).not.toHaveBeenCalled()
    chart?.setCandles(rows(0, 3), 'latest')
    expect(library.candles.setData).toHaveBeenCalledTimes(2)
    library.emitRange(null)
    chart?.setCandles(rows(-2, 5), 'history')
    expect(library.timeScale.setVisibleLogicalRange).not.toHaveBeenCalled()
    library.emitRange({ from: 0, to: 2 })
    chart?.setCandles([], 'history')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 2 })
    chart?.setCandles(rows(0, 3), 'history')
    expect(library.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 2 })
  })

  it('十字线返回对应已知蜡烛，空白和非 Unix 时间返回空值', () => {
    const initial = rows(0, 2)
    mount().setCandles(initial, 'initial')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(onCrosshair).toHaveBeenLastCalledWith(initial[0])
    const updated = candle(0, { close: 1.5 })
    chart?.setCandles([updated, candle(1)], 'latest')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(onCrosshair).toHaveBeenLastCalledWith(updated)
    for (const event of [{}, { time: 1 }, { time: '2026-10-09' }, { time: { year: 2026, month: 10, day: 9 } }]) {
      library.emitCrosshair(event)
      expect(onCrosshair).toHaveBeenLastCalledWith(null)
    }
  })

  it('手动和观察器调整尺寸，回到最新通过共享时间轴滚动', () => {
    mount().scrollToLatest()
    expect(library.timeScale.scrollToRealTime).toHaveBeenCalledOnce()
    Object.defineProperties(container, { clientWidth: { value: 720 }, clientHeight: { value: 420 } })
    chart?.resize()
    library.emitResize()
    expect(library.chart.resize).toHaveBeenCalledTimes(2)
    expect(library.chart.resize).toHaveBeenLastCalledWith(720, 420)
  })

  it('卸载只释放一次订阅、观察器和画布，延迟事件与调用保持静默', () => {
    mount().setCandles(rows(0, 150), 'initial')
    chart?.dispose()
    chart?.dispose()
    expect(library.chart.unsubscribeCrosshairMove).toHaveBeenCalledWith(library.chart.subscribeCrosshairMove.mock.calls[0]?.[0])
    expect(library.timeScale.unsubscribeVisibleLogicalRangeChange)
      .toHaveBeenCalledWith(library.timeScale.subscribeVisibleLogicalRangeChange.mock.calls[0]?.[0])
    expect(library.observer.disconnect).toHaveBeenCalledOnce()
    expect(library.chart.remove).toHaveBeenCalledOnce()
    library.emitResize()
    library.emitCrosshair({ time: epoch / 1000 })
    library.emitRange({ from: 0, to: 100 })
    chart?.setCandles(rows(0, 3), 'latest')
    chart?.scrollToLatest()
    chart?.resize()
    expect(onCrosshair).not.toHaveBeenCalled()
    expect(onHistory).not.toHaveBeenCalled()
    expect(library.chart.resize).not.toHaveBeenCalled()
    expect(library.timeScale.scrollToRealTime).not.toHaveBeenCalled()
    expect(library.candles.setData).toHaveBeenCalledTimes(1)
  })
})
