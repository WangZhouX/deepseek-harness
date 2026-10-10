// @vitest-environment jsdom
/** 外部图表库替身保留真实 pane 生命周期，生产图层和 primitive 均实际运行。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import { TickMarkType, type IPrimitivePaneRenderer, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts'
import type { IndicatorInstance, IndicatorKind, IndicatorMarker, IndicatorPreferences, IndicatorResult, IndicatorSeriesKey } from '../src/indicators/types.ts'
import { mountCandleChart, type CandleChart } from '../src/web/candle-chart.ts'
import type { IndicatorOverlayPrimitive } from '../src/web/indicator-primitives.ts'

const library = vi.hoisted(() => {
  type Primitive = { attached?: (args: unknown) => void; detached?: () => void; paneViews?: () => readonly unknown[] }
  type Pane = ReturnType<typeof newPane>
  const panes: Pane[] = []
  const series: ReturnType<typeof newSeries>[] = []
  const markerWrappers: {
    setMarkers: ReturnType<typeof vi.fn>
    detach: ReturnType<typeof vi.fn>
    markers: () => readonly SeriesMarker<Time>[]
  }[] = []
  const createSeriesMarkers = vi.fn((_series: unknown, initial: SeriesMarker<Time>[], _options: Record<string, unknown>) => {
    let current = initial
    const wrapper = { setMarkers: vi.fn((markers: SeriesMarker<Time>[]) => { current = markers }), detach: vi.fn(), markers: () => current }
    markerWrappers.push(wrapper)
    return wrapper
  })
  let range: { from: number; to: number } | null = null
  let onRange: ((value: typeof range) => void) | undefined
  let onCrosshair: ((event: { time?: number }) => void) | undefined
  const requestUpdate = vi.fn()
  function newPane(preserve: boolean) {
    const pane = {
      preserve, setStretchFactor: vi.fn(),
      paneIndex: () => panes.indexOf(pane),
      moveTo: vi.fn((index: number) => { panes.splice(panes.indexOf(pane), 1); panes.splice(index, 0, pane) }),
      attachPrimitive: vi.fn((primitive: Primitive) => { primitive.attached?.({ chart, pane, requestUpdate }) }),
      detachPrimitive: vi.fn((primitive: Primitive) => { primitive.detached?.() }),
    }
    return pane
  }
  function newSeries(type: string, pane: Pane, options: Record<string, unknown>) {
    return {
      type, pane, options, setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn(), getPane: () => pane,
      priceToCoordinate: vi.fn((price: number) => 200 - price * 2),
      attachPrimitive: vi.fn((primitive: Primitive) => { primitive.attached?.({ chart, series: series[0], requestUpdate }) }),
      detachPrimitive: vi.fn((primitive: Primitive) => { primitive.detached?.() }),
    }
  }
  const timeScale = {
    getVisibleLogicalRange: vi.fn(() => range),
    setVisibleLogicalRange: vi.fn((value: NonNullable<typeof range>) => { range = value; onRange?.(value) }),
    scrollToRealTime: vi.fn(), logicalToCoordinate: vi.fn((logical: number) => logical * 10),
    subscribeVisibleLogicalRangeChange: vi.fn((listener: typeof onRange) => { onRange = listener }),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
  }
  const chart = {
    addSeries: vi.fn((type: string, options: Record<string, unknown>, paneIndex: number = 0) => {
      while (panes.length <= paneIndex) panes.push(newPane(false))
      const result = newSeries(type, panes[paneIndex]!, options)
      series.push(result)
      return result
    }),
    removeSeries: vi.fn((value: ReturnType<typeof newSeries>) => {
      series.splice(series.indexOf(value), 1)
      if (!value.pane.preserve && !series.some(item => item.pane === value.pane)) panes.splice(panes.indexOf(value.pane), 1)
    }),
    addPane: vi.fn((preserve: boolean) => { const pane = newPane(preserve); panes.push(pane); return pane }),
    removePane: vi.fn((index: number) => { panes.splice(index, 1) }),
    panes: () => panes, applyOptions: vi.fn(), timeScale: () => timeScale,
    subscribeCrosshairMove: vi.fn((listener: typeof onCrosshair) => { onCrosshair = listener }),
    unsubscribeCrosshairMove: vi.fn(), resize: vi.fn(), remove: vi.fn(),
  }
  class ResizeObserver { observe = vi.fn(); disconnect = vi.fn() }
  return {
    chart, panes, series, timeScale, requestUpdate, ResizeObserver, markerWrappers, createSeriesMarkers,
    createChart: vi.fn(() => chart),
    emitRange(value: NonNullable<typeof range>) { range = value; onRange?.(value) },
    emitCrosshair(event: { time?: number }) { onCrosshair?.(event) },
    reset() { panes.splice(0); series.splice(0); markerWrappers.splice(0); range = null; onRange = undefined; onCrosshair = undefined },
  }
})

vi.mock('lightweight-charts', async importOriginal => ({
  TickMarkType: (await importOriginal<typeof import('lightweight-charts')>()).TickMarkType,
  createChart: library.createChart, CandlestickSeries: 'candles', HistogramSeries: 'histogram', LineSeries: 'line',
  createSeriesMarkers: library.createSeriesMarkers,
  ColorType: { Solid: 'solid' }, CrosshairMode: { Normal: 0 }, LineStyle: { Solid: 0, Dashed: 2 },
}))

const epoch = 1_700_000_000_000
const candles: readonly MarketCandle[] = Array.from({ length: 4 }, (_, index) => ({
  openTime: epoch + index * 60_000, closeTime: epoch + (index + 1) * 60_000 - 1,
  open: 10, high: 13, low: 9, close: 12,
  volume: { value: 20, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null,
}))

function instance(kind: IndicatorKind, changes: Partial<IndicatorInstance> = {}): IndicatorInstance {
  return { kind, visible: true, colors: ['#123456', '#abcdef', '#456789'], lineWidth: 2, parameters: {}, ...changes } as IndicatorInstance
}
function preferences(indicators: readonly IndicatorInstance[]): IndicatorPreferences {
  return {
    version: 1, indicators, favorites: [], chart: {
      timezone: 'utc', background: '#ffffff', gridColor: '#eeeeee', upColor: '#112233', downColor: '#445566',
      crosshairColor: '#778899', axisTextColor: '#667788', showVerticalGrid: false, showHorizontalGrid: true,
    },
  }
}
function result(kind: IndicatorKind, changes: Partial<IndicatorResult> = {}): IndicatorResult {
  return {
    algorithmVersion: 1, kind, placement: ['volume', 'macd', 'kdj', 'rsi', 'atr', 'obv'].includes(kind) ? 'pane' : 'overlay',
    status: 'ready', reason: null, series: [], regions: [], candles: [], directions: [], unit: null, anchorTime: null,
    ...changes,
  }
}
function legendTexts(paneIndex = 0): string[] {
  const primitive = library.panes[paneIndex]!.attachPrimitive.mock.calls.at(-1)![0] as {
    paneViews: () => readonly { renderer: () => { draw: (target: unknown) => void } }[]
  }
  const text: string[] = []
  primitive.paneViews()[0]!.renderer().draw({
    useMediaCoordinateSpace: (render: (scope: unknown) => void) => {
      render({ context: { save() {}, restore() {}, fillText(value: string) { text.push(value) } }, mediaSize: { width: 2000 } })
    },
  })
  return text
}
function marker(changes: Partial<IndicatorMarker> = {}): IndicatorMarker {
  return { id: 'event', openTime: epoch, value: 10, confirmedAt: epoch + 60_000, labelKey: 'buy', direction: 'up', colorIndex: 1, ...changes }
}
function panelTexts(): string[] {
  const primitive = library.panes[0]!.attachPrimitive.mock.calls.at(-1)![0] as {
    paneViews: () => readonly { renderer: () => IPrimitivePaneRenderer }[]
  }
  const text: string[] = []
  type Target = Parameters<IPrimitivePaneRenderer['draw']>[0]
  type Scope = Parameters<Parameters<Target['useMediaCoordinateSpace']>[0]>[0]
  const context: Partial<CanvasRenderingContext2D> = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
    fillText(value: string) { text.push(value) },
  }
  const scope: Scope = { context: context as CanvasRenderingContext2D, mediaSize: { width: 800, height: 400 } as Scope['mediaSize'] }
  const target: Pick<Target, 'useMediaCoordinateSpace'> = { useMediaCoordinateSpace<T>(draw: (scope: Scope) => T): T { return draw(scope) } }
  primitive.paneViews()[0]!.renderer().draw(target as Target)
  return text
}
const points = [
  { openTime: epoch - 60_000, value: 8, confirmedAt: epoch },
  { openTime: epoch, value: 10, confirmedAt: epoch + 60_000 },
  { openTime: epoch + 60_000, value: -2, confirmedAt: epoch + 120_000 },
]
let chart: CandleChart
let container: HTMLDivElement
let history: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  vi.clearAllMocks(); library.reset()
  vi.stubGlobal('ResizeObserver', library.ResizeObserver)
  vi.setSystemTime(epoch + 90_000)
  container = document.createElement('div')
  document.body.append(container)
  history = vi.fn<() => void>()
  chart = mountCandleChart(container, { quoteAsset: 'USDT', volumeUnit: 'BTC', volumeKind: 'base-asset' }, {
    onHistory: history, onCrosshair: vi.fn(),
  })
})
afterEach(() => { chart.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren() })

describe('指标图层公开接口', () => {
  it('足迹和水平分布挂到真实主价格轴，不增加空副图，重载或隐藏清理图元', () => {
    chart.setCandles(candles, 'initial')
    const footprint = result('footprint', { heatmap: { mode: 'footprint', unit: 'BTC', cells: [{
      from: epoch, to: epoch + 60_000, lower: 10, upper: 11, buy: 3, sell: 2, value: 5, colorIndex: 0, confirmedAt: epoch + 60_000,
    }] } })
    const profile = result('orderbook-profile', { profile: {
      kind: 'book', from: epoch, to: epoch + 60_000, observedAt: epoch + 60_000, unit: 'BTC',
      levels: [{ lower: 10, upper: 11, buy: 3, sell: 2, value: 5, colorIndex: 0 }],
    } })
    chart.setIndicators([footprint, profile], preferences([instance('footprint'), instance('orderbook-profile')]))
    const prices = library.series[0]!
    expect(prices.attachPrimitive).toHaveBeenCalledTimes(2)
    expect(library.series).toHaveLength(1)
    expect(library.panes).toHaveLength(1)
    chart.setIndicators([footprint, profile], preferences([instance('footprint', { colors: ['#ff0000', '#00ff00'] }), instance('orderbook-profile')]))
    expect(prices.attachPrimitive).toHaveBeenCalledTimes(2)
    chart.setIndicators([result('footprint', { status: 'loading' }), profile], preferences([instance('footprint'), instance('orderbook-profile')]))
    expect(prices.detachPrimitive).toHaveBeenCalledOnce()
    chart.setIndicators([profile], preferences([instance('orderbook-profile', { visible: false })]))
    expect(prices.detachPrimitive).toHaveBeenCalledTimes(2)
    chart.setIndicators([profile], preferences([instance('orderbook-profile')]))
    chart.dispose()
    expect(prices.detachPrimitive).toHaveBeenCalledTimes(3)
  })

  it('真实摘要按观察时刻过滤，历史十字线不能看到未来盘口或成交统计', () => {
    vi.setSystemTime(epoch + 300_000)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('footprint', { heatmap: { mode: 'liquidity', unit: 'BTC', cells: [{
      from: epoch + 120_000, to: epoch + 180_000, lower: 10, upper: 11, buy: 3, sell: 2, value: 5,
      colorIndex: 0, confirmedAt: epoch + 180_000,
    }] }, summaries: [
      { key: 'volume', value: 11, unit: 'BTC', observedAt: epoch + 60_000 },
      { key: 'volume', value: 23, unit: 'BTC', observedAt: epoch + 180_000 },
      { key: 'delta', value: 3, unit: null, observedAt: epoch + 180_000 },
      { key: 'volume', value: 7, unit: 'BTC', observedAt: epoch + 30_000 },
    ] })], preferences([instance('footprint')]))
    expect(legendTexts()[0]).toContain('成交量 23 BTC')
    expect(legendTexts()[0]).not.toContain('成交量 11 BTC')
    expect(legendTexts()[0]).toContain('成交量Delta 3')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(legendTexts()[0]).not.toContain('23 BTC')
    expect(legendTexts()[0]).toContain('成交量 11 BTC')
    library.emitCrosshair({ time: (epoch + 120_000) / 1000 })
    expect(legendTexts()[0]).toContain('成交量 23 BTC')
    library.emitCrosshair({ time: (epoch - 60_000) / 1000 })
    expect(legendTexts()[0]).not.toContain('23 BTC')
  })

  it('波段回归与POC按历史可知时刻隐藏真实线段，恢复最新时重绘，经典均线不受影响', () => {
    vi.setSystemTime(epoch + 300_000)
    chart.setCandles(candles, 'initial')
    const formed = candles.map(candle => ({ openTime: candle.openTime, value: 12.345, confirmedAt: epoch + 240_000 }))
    const swing = result('swing-volume-profile', { unit: 'USDT', series: [
      { key: 'regression', type: 'line', colorIndex: 0, points: formed },
      { key: 'poc', type: 'line', colorIndex: 2, points: formed.map(point => ({ ...point, value: 6.789 })) },
    ] })
    chart.setIndicators([swing, result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points: formed }] })],
      preferences([instance('swing-volume-profile'), instance('ma')]))
    const lines = library.series.filter(item => item.type === 'line')
    const regression = lines[0]!, poc = lines[1]!, ma = lines[2]!
    const original = candles.map(candle => ({ time: candle.openTime / 1000, value: 12.345 }))
    const view = library.timeScale.getVisibleLogicalRange()
    library.emitCrosshair({ time: epoch / 1000 })
    const empty = candles.map(candle => ({ time: candle.openTime / 1000 }))
    expect(regression.setData).toHaveBeenLastCalledWith(empty)
    expect(poc.setData).toHaveBeenLastCalledWith(empty)
    expect(ma.setData).toHaveBeenCalledOnce()
    expect(legendTexts()[0]).not.toContain('12.345 USDT')
    expect(legendTexts()[0]).not.toContain('6.789 USDT')
    expect(legendTexts()[1]).toContain('12.345')
    library.emitCrosshair({})
    expect(regression.setData).toHaveBeenLastCalledWith(original)
    expect(poc.setData.mock.calls.at(-1)![0]).toEqual(candles.map(candle => ({ time: candle.openTime / 1000, value: 6.789 })))
    expect(legendTexts()[0]).toContain('12.345 USDT')
    expect(legendTexts()[0]).toContain('6.789 USDT')
    expect(library.timeScale.getVisibleLogicalRange()).toEqual(view)
  })


  it('事件标记只挂真实轴内且已确认的柱，价格位置和独立颜色使用原生箭头', () => {
    vi.setSystemTime(epoch + 400_000)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([], preferences([instance('ut-bot')]))
    expect(library.createSeriesMarkers).not.toHaveBeenCalled()
    chart.setIndicators([result('ut-bot', { markers: [
      marker({ id: 'late', openTime: epoch + 120_000, labelKey: 'sell', direction: 'down', colorIndex: 2, confirmedAt: epoch + 180_000 }),
      marker({ id: 'outside', openTime: epoch - 60_000 }),
      marker({ id: 'not-axis', openTime: epoch + 1 }),
      marker({ id: 'future', confirmedAt: epoch + 500_000 }),
      marker({ id: 'past-window', confirmedAt: epoch + 300_000 }),
      marker({ id: 'early' }),
      marker({ id: 'neutral', openTime: epoch + 60_000, direction: 'neutral', labelKey: 'doji', confirmedAt: epoch + 120_000 }),
    ] })], preferences([instance('ut-bot')]))
    expect(library.createSeriesMarkers).toHaveBeenCalledOnce()
    expect(library.createSeriesMarkers).toHaveBeenLastCalledWith(library.series[0], expect.any(Array), { autoScale: false, zOrder: 'aboveSeries' })
    expect(library.markerWrappers[0]!.markers()).toEqual([
      { id: 'ut-bot:early', time: epoch / 1000, price: 10, position: 'atPriceBottom', shape: 'arrowUp', color: '#abcdef', text: '买入' },
      { id: 'ut-bot:neutral', time: (epoch + 60_000) / 1000, price: 10, position: 'atPriceMiddle', shape: 'circle', color: '#abcdef', text: '十字星' },
      { id: 'ut-bot:late', time: (epoch + 120_000) / 1000, price: 10, position: 'atPriceTop', shape: 'arrowDown', color: '#456789', text: '卖出' },
    ])
    expect(library.panes).toHaveLength(1)
    expect(library.series).toHaveLength(1)
  })

  it('不同指标共享标记生命周期，样式、重排和轴变化后重新投影，隐藏全部释放', () => {
    chart.setCandles(candles, 'initial')
    const outputs = [result('ut-bot', { markers: [marker()] }), result('patterns', { markers: [marker({ labelKey: 'doji', direction: 'neutral', colorIndex: 9 })] })]
    chart.setIndicators(outputs, preferences([instance('ut-bot'), instance('patterns')]))
    const wrapper = library.markerWrappers[0]!
    expect(wrapper.markers().map(item => item.id)).toEqual(['ut-bot:event', 'patterns:event'])
    expect(wrapper.markers()[1]?.color).toBe('#123456')
    chart.setIndicators(outputs, preferences([instance('patterns'), instance('ut-bot', { colors: ['#ff0000', '#00ff00'] })]))
    expect(library.createSeriesMarkers).toHaveBeenCalledOnce()
    expect(wrapper.markers().map(item => item.id)).toEqual(['patterns:event', 'ut-bot:event'])
    expect(wrapper.markers()[1]?.color).toBe('#00ff00')
    chart.setCandles(candles.slice(1), 'latest')
    expect(wrapper.detach).toHaveBeenCalledOnce()
    chart.setCandles(candles, 'history')
    expect(library.createSeriesMarkers).toHaveBeenCalledTimes(2)
    chart.setIndicators(outputs, preferences([instance('ut-bot', { visible: false }), instance('patterns', { visible: false })]))
    expect(library.markerWrappers[1]!.detach).toHaveBeenCalledOnce()
    chart.setIndicators(outputs, preferences([instance('ut-bot')]))
    chart.dispose()
    expect(library.markerWrappers[2]!.detach).toHaveBeenCalledOnce()
  })

  it('事件图例只在真正确认柱显示标签，不能把回画锚点当成当时已知信号', () => {
    vi.setSystemTime(epoch + 300_000)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('indicator-divergence', { unit: 'USDT', markers: [marker({ confirmedAt: epoch + 180_000, labelKey: 'bullish-divergence' })] })], preferences([instance('indicator-divergence')]))
    expect(legendTexts()[0]).not.toContain('底背离')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(legendTexts()[0]).not.toContain('底背离')
    library.emitCrosshair({ time: (epoch + 120_000) / 1000 })
    expect(legendTexts()[0]).toContain('底背离 已确认 2023-11-14T22:16:20.000Z')
    expect(legendTexts()[0]).not.toContain('10 USDT')
    library.emitCrosshair({ time: (epoch - 60_000) / 1000 })
    expect(legendTexts()[0]).not.toContain('底背离')
  })

  it('区域强度和失效状态只在各自可知时刻显示，独立于FVG回填状态', () => {
    vi.setSystemTime(epoch + 300_000)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('support-resistance', { zones: [{
      id: 'support', from: epoch, to: epoch + 180_000, lower: 9, upper: 10, kind: 'support', confirmedAt: epoch + 60_000,
      strength: 3, updatedAt: epoch + 180_000, status: 'invalidated', colorIndex: 0,
    }] })], preferences([instance('support-resistance')]))
    library.emitCrosshair({ time: (epoch + 60_000) / 1000 })
    expect(legendTexts()[0]).toContain('支撑 9–10 有效')
    expect(legendTexts()[0]).not.toContain('触碰强度')
    expect(legendTexts()[0]).not.toContain('已失效')
    expect(legendTexts()[0]).not.toContain('未回填')
    library.emitCrosshair({ time: (epoch + 120_000) / 1000 })
    expect(legendTexts()[0]).toContain('支撑 9–10 已失效')
    expect(legendTexts()[0]).toContain('触碰强度 3')
    library.emitCrosshair({ time: (epoch - 60_000) / 1000 })
    expect(legendTexts()[0]).not.toContain('9–10')
  })

  it('事件区间迟到时挂载价格图元，移除区间释放图元而不动基础轴', () => {
    chart.setIndicators([], preferences([instance('indicator-divergence')]))
    const prices = library.series[0]!
    expect(prices.attachPrimitive).not.toHaveBeenCalled()
    chart.setIndicators([result('indicator-divergence', { segments: [{
      id: 'segment', from: epoch, to: epoch + 60_000, fromValue: 9, toValue: 10, confirmedAt: epoch + 60_000,
      direction: 'up', labelKey: 'bullish-divergence', colorIndex: 1,
    }] })], preferences([instance('indicator-divergence')]))
    expect(prices.attachPrimitive).toHaveBeenCalledOnce()
    expect(library.series).toHaveLength(1)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('indicator-divergence')], preferences([instance('indicator-divergence')]))
    expect(prices.detachPrimitive).toHaveBeenCalledOnce()
    expect(library.panes).toHaveLength(1)
  })

  it('多周期结构面板在主图内显示各来源状态，只采用当前柱已确认的结构', () => {
    vi.setSystemTime(epoch + 300_000)
    chart.setCandles(candles, 'initial')
    const structure = result('multi-timeframe-structure', { structure: [
      { interval: '1h', status: 'ready', points: [
        { openTime: epoch, trend: 'up', confirmedAt: epoch + 60_000 },
        { openTime: epoch + 180_000, trend: 'down', confirmedAt: epoch + 240_000 },
      ] },
      { interval: '4h', status: 'loading', points: [] },
      { interval: '1d', status: 'error', points: [] },
    ] })
    chart.setIndicators([structure], preferences([instance('multi-timeframe-structure')]))
    expect(library.panes).toHaveLength(1)
    expect(library.series).toHaveLength(1)
    expect(library.panes[0]!.attachPrimitive).toHaveBeenCalledTimes(2)
    expect(panelTexts()).toEqual(['多周期结构面板', '1小时 · 空头', '4小时 · 读取中', '1日 · 读取失败'])
    library.emitCrosshair({ time: epoch / 1000 })
    expect(panelTexts()).toEqual(['多周期结构面板', '1小时 · 多头', '4小时 · 读取中', '1日 · 读取失败'])
    library.emitCrosshair({ time: (epoch + 60_000) / 1000 })
    expect(panelTexts()[1]).toBe('1小时 · 预热中')
    chart.setIndicators([structure], preferences([instance('multi-timeframe-structure', { visible: false })]))
    expect(library.panes[0]!.detachPrimitive).toHaveBeenCalledOnce()
  })

  it('结构来源尚未发布、空轴或未确认时保留等待状态，震荡色支持单色偏好', () => {
    chart.setIndicators([], preferences([instance('multi-timeframe-structure')]))
    expect(library.panes[0]!.attachPrimitive).toHaveBeenCalledOnce()
    const output = result('multi-timeframe-structure', { structure: [
      { interval: '15m', status: 'ready', points: [{ openTime: epoch, trend: 'neutral', confirmedAt: epoch + 60_000 }] },
      { interval: '4h', status: 'ready', points: [{ openTime: epoch, trend: 'up', confirmedAt: epoch + 120_000 }] },
      { interval: '1d', status: 'warming', points: [] },
    ] })
    chart.setIndicators([output], preferences([instance('multi-timeframe-structure', { colors: ['#123456'] })]))
    expect(panelTexts()).toEqual(['多周期结构面板', '15m · 预热中', '4小时 · 预热中', '1日 · 预热中'])
    chart.setCandles(candles.slice(0, 1), 'initial')
    expect(panelTexts()).toEqual(['多周期结构面板', '15m · 震荡', '4小时 · 预热中', '1日 · 预热中'])
    chart.dispose()
    expect(library.panes[0]!.detachPrimitive).toHaveBeenCalledTimes(2)
  })

  it('UTC日累计CVD跨日分段，Delta柱保留真实单位和原轴', () => {
    const day = 86_400_000
    const sessions = [day - 60_000, day, day + 60_000].map(openTime => ({ ...candles[0]!, openTime, closeTime: openTime + 59_999 }))
    chart.setCandles(sessions, 'initial')
    const dailyPoints = sessions.map((candle, index) => ({
      openTime: candle.openTime, value: index + 1, confirmedAt: candle.closeTime + 1,
    }))
    chart.setIndicators([result('cvd-divergence', { placement: 'pane', unit: 'BTC', series: [
      { key: 'cvd', type: 'line', colorIndex: 0, points: dailyPoints },
      { key: 'delta', type: 'histogram', colorIndex: 1, points: dailyPoints },
    ] })], preferences([instance('cvd-divergence')]))
    const lines = library.series.filter(item => item.type === 'line')
    expect(lines).toHaveLength(2)
    expect(lines[1]!.setData).toHaveBeenLastCalledWith(dailyPoints.slice(1).map(point => ({
      time: point.openTime / 1000, value: point.value,
    })))
    expect(library.series.filter(item => item.type === 'histogram')).toHaveLength(1)
  })


  it('经典振荡指标在结果发布前按目录创建副图，均线与一目保持主图', () => {
    chart.setCandles(candles, 'initial')
    chart.setIndicators([], preferences(['cci', 'qqe', 'mtf-macd', 'hma', 'gmma', 'ichimoku'].map(kind => instance(kind as IndicatorKind))))
    expect(library.panes).toHaveLength(4)
    expect(legendTexts(1)[0]).toContain('CCI')
    expect(legendTexts(2)[0]).toContain('QQE')
    expect(legendTexts(3)[0]).toContain('MACD')
    expect(legendTexts().join('\n')).toContain('HMA')
    expect(legendTexts().join('\n')).toContain('GMMA')
  })

  it('真实结果的图层归属优先于目录等待状态的归属', () => {
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('rsi', { placement: 'overlay' })], preferences([instance('rsi')]))
    expect(library.panes).toHaveLength(1)
    expect(legendTexts()[0]).toContain('RSI')
  })

  it('SAR与挤压状态使用独立圆点，零值逐点颜色与缺口都不产生柱或连线', () => {
    chart.setCandles(candles, 'initial')
    const statePoints = [
      { openTime: epoch - 60_000, value: 0, confirmedAt: epoch, colorIndex: 0 },
      { openTime: epoch, value: 0, confirmedAt: epoch + 60_000, colorIndex: 1 },
      { openTime: epoch + 180_000, value: 0, confirmedAt: epoch + 240_000, colorIndex: 2 },
    ]
    chart.setIndicators([
      result('sar', { series: [{ key: 'sar', type: 'points', colorIndex: 0, points: statePoints }] }),
      result('squeeze', { placement: 'pane', series: [{ key: 'squeeze-state', type: 'points', colorIndex: 0, points: statePoints }] }),
    ], preferences([instance('sar'), instance('squeeze')]))
    const dots = library.series.filter(item => item.type === 'line')
    expect(dots).toHaveLength(2)
    expect(library.series.filter(item => item.type === 'histogram')).toHaveLength(0)
    expect(dots.map(dot => dot.pane.paneIndex())).toEqual([0, 1])
    for (const dot of dots) {
      expect(dot.options).toMatchObject({ lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 })
      expect(dot.setData).toHaveBeenLastCalledWith([
        { time: epoch / 1000, value: 0, color: '#abcdef' },
        { time: (epoch + 180_000) / 1000, value: 0, color: '#456789' },
      ])
    }
    library.emitCrosshair({ time: (epoch + 180_000) / 1000 })
    expect(legendTexts(1)[0]).toContain('0 暂定')
    const range = library.timeScale.getVisibleLogicalRange()
    chart.setIndicators([], preferences([]))
    expect(library.series).toHaveLength(1)
    expect(library.panes).toHaveLength(1)
    expect(library.timeScale.getVisibleLogicalRange()).toEqual(range)
  })

  it('圆点样式复用series并刷新逐点颜色，缺省颜色使用输出主色', () => {
    chart.setCandles(candles, 'initial')
    const sar = result('sar', { series: [{ key: 'sar', type: 'points', colorIndex: 0, points: [
      { openTime: epoch, value: 10, confirmedAt: epoch + 60_000 },
      { openTime: epoch + 180_000, value: 11, confirmedAt: epoch + 240_000, colorIndex: 1 },
    ] }] })
    chart.setIndicators([sar], preferences([instance('sar')]))
    const dot = library.series.find(item => item.type === 'line')!
    chart.setIndicators([sar], preferences([instance('sar', { colors: ['#ff0000', '#00ff00'], lineWidth: 4 })]))
    expect(library.series.filter(item => item.type === 'line')).toEqual([dot])
    expect(dot.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
      color: '#ff0000', lineWidth: 4, lineVisible: false, pointMarkersVisible: true,
    }))
    expect(dot.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 10 }, { time: (epoch + 180_000) / 1000, value: 11, color: '#00ff00' },
    ])
  })

  it('挤压动量保留价格单位，零轴状态点与图例使用无量纲数值', () => {
    chart.setCandles(candles.slice(0, 1), 'initial')
    chart.setIndicators([result('squeeze', { placement: 'pane', unit: 'USDT', series: [
      { key: 'momentum', type: 'histogram', colorIndex: 0, points: [{ openTime: epoch, value: 12.5, confirmedAt: epoch + 60_000 }] },
      { key: 'squeeze-state', type: 'points', colorIndex: 1, points: [{ openTime: epoch, value: 0, confirmedAt: epoch + 60_000 }] },
    ] })], preferences([instance('squeeze')]))
    const momentum = library.series.find(item => item.type === 'histogram')!
    const state = library.series.find(item => item.type === 'line')!
    expect((momentum.options.priceFormat as { formatter: (value: number) => string }).formatter(12.5)).toBe('12.5 USDT')
    expect((state.options.priceFormat as { formatter: (value: number) => string }).formatter(0)).toBe('0')
    expect(legendTexts(1)[0]).toContain('12.5 USDT')
    expect(legendTexts(1)[0]).not.toContain('0 USDT')
  })

  it('GMMA十二条独立均线保留完整颜色和同一基础时间轴', () => {
    chart.setCandles(candles, 'initial')
    const colors = Array.from({ length: 12 }, (_, index) => `#${(index + 1).toString(16).padStart(6, '0')}`)
    chart.setIndicators([result('gmma', { series: colors.map((_, index) => ({
      key: `gmma${index + 1}` as IndicatorSeriesKey, type: 'line', colorIndex: index, points,
    })) })], preferences([instance('gmma', { colors })]))
    const lines = library.series.filter(item => item.type === 'line')
    expect(lines).toHaveLength(12)
    expect(lines.map(line => line.options.color)).toEqual(colors)
    expect(library.panes).toHaveLength(1)
    for (const line of lines) expect(line.setData.mock.calls.at(-1)?.[0]).toHaveLength(candles.length)
  })

  it('一目云挂载主图图元，区域显示保持自身确认时刻并完整释放', () => {
    chart.setCandles(candles, 'initial')
    const ichimoku = result('ichimoku', { regions: [{
      from: epoch, to: epoch + 60_000, lower: 10, upper: 12, direction: 'up', confirmedAt: epoch + 120_000, status: 'open',
    }] })
    chart.setIndicators([ichimoku], preferences([instance('ichimoku', {
      colors: ['#123456', '#234567', '#345678', '#456789', '#56789a', '#109e7c', '#e84d64'],
    })]))
    const prices = library.series[0]!
    expect(prices.attachPrimitive).toHaveBeenCalledOnce()
    const cloud = prices.attachPrimitive.mock.calls[0]![0] as IndicatorOverlayPrimitive
    type Target = Parameters<IPrimitivePaneRenderer['draw']>[0]
    type Scope = Parameters<Parameters<Target['useMediaCoordinateSpace']>[0]>[0]
    const context: Partial<CanvasRenderingContext2D> = {
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
      fillRect: vi.fn(), strokeRect: vi.fn(), setLineDash: vi.fn(),
    }
    const scope: Scope = { context: context as CanvasRenderingContext2D, mediaSize: { width: 200, height: 200 } as Scope['mediaSize'] }
    const target: Pick<Target, 'useMediaCoordinateSpace'> = {
      useMediaCoordinateSpace<T>(draw: (scope: Scope) => T): T { return draw(scope) },
    }
    cloud.paneViews()[0]!.renderer()!.draw(target as Target)
    expect(context.fillStyle).toBe('#109e7c')
    expect(context.fillRect).toHaveBeenCalledOnce()
    expect(context.strokeRect).not.toHaveBeenCalled()
    expect(legendTexts()[0]).not.toContain('未回填')
    expect(legendTexts()[0]).not.toContain('已确认')
    expect(legendTexts()[0]).toContain('暂定')
    chart.setIndicators([ichimoku], preferences([instance('ichimoku', {
      colors: ['#123456', '#234567', '#345678', '#456789', '#56789a', '#ff0000', '#e84d64'],
    })]))
    expect(prices.attachPrimitive).toHaveBeenCalledOnce()
    cloud.paneViews()[0]!.renderer()!.draw(target as Target)
    expect(context.fillStyle).toBe('#ff0000')
    chart.setIndicators([], preferences([]))
    expect(prices.detachPrimitive).toHaveBeenCalledOnce()
  })

  it('VWAP跨缺少日锚点的区间保留WhitespaceData，不把两端有效值连起来', () => {
    const day = 86_400_000
    const sessions = [0, day, day + 60_000, day * 2].map(offset => ({
      ...candles[0]!, openTime: epoch + offset, closeTime: epoch + offset + 59_999,
    }))
    chart.setCandles(sessions, 'initial')
    chart.setIndicators([result('vwap', { series: [{ key: 'vwap', type: 'line', colorIndex: 0, points: [
      { openTime: sessions[0]!.openTime, value: 10, confirmedAt: sessions[0]!.closeTime + 1 },
      { openTime: sessions[3]!.openTime, value: 12, confirmedAt: sessions[3]!.closeTime + 1 },
    ] }] })], preferences([instance('vwap')]))
    const lines = library.series.filter(item => item.type === 'line')
    expect(lines).toHaveLength(2)
    const line = lines[0]!
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: sessions[0]!.openTime / 1000, value: 10 },
      { time: sessions[1]!.openTime / 1000 },
      { time: sessions[2]!.openTime / 1000 },
      { time: sessions[3]!.openTime / 1000 },
    ])
    expect(lines[1]!.setData).toHaveBeenLastCalledWith([{ time: sessions[3]!.openTime / 1000, value: 12 }])
  })

  it('最新基础K线缺少VWAP时图例留白，不能拿昨日数值冒充最新', () => {
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('vwap', { series: [{ key: 'vwap', type: 'line', colorIndex: 0, points }] })], preferences([instance('vwap')]))
    expect(legendTexts()).toEqual(['VWAP · 已就绪 · VWAP —'])
    library.emitCrosshair({ time: epoch / 1000 })
    expect(legendTexts()).toEqual(['VWAP · 已就绪 · VWAP 10'])
    library.emitCrosshair({})
    expect(legendTexts()).toEqual(['VWAP · 已就绪 · VWAP —'])
  })

  it('基础K线尚未到达时图例不把已有指标结果当作最新值', () => {
    chart.setIndicators([result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] })], preferences([instance('ma')]))
    expect(legendTexts()).toEqual(['MA · 已就绪 · 均线1 —'])
  })

  it('分段折线复用样式，补齐缺口后释放旧段，隐藏后释放全部段', () => {
    chart.setCandles(candles, 'initial')
    const gapPoints = [
      { openTime: candles[0]!.openTime, value: 10, confirmedAt: candles[0]!.closeTime + 1 },
      { openTime: candles[3]!.openTime, value: 12, confirmedAt: candles[3]!.closeTime + 1 },
    ]
    const vwap = result('vwap', { series: [{ key: 'vwap', type: 'line', colorIndex: 0, points: gapPoints }] })
    chart.setIndicators([vwap], preferences([instance('vwap')]))
    const lines = library.series.filter(item => item.type === 'line')
    expect(lines).toHaveLength(2)
    for (const line of lines) line.setData.mockClear()
    const range = library.timeScale.getVisibleLogicalRange()
    chart.setIndicators([vwap], preferences([instance('vwap', { lineWidth: 4, colors: ['#ff0000'] })]))
    for (const line of lines) {
      expect(line.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ color: '#ff0000', lineWidth: 4 }))
      expect(line.setData).not.toHaveBeenCalled()
    }
    expect(library.timeScale.getVisibleLogicalRange()).toEqual(range)
    const added = library.chart.addSeries.mock.calls.length
    chart.setIndicators([result('vwap', { series: [{ key: 'vwap', type: 'line', colorIndex: 0,
      points: gapPoints.map(point => ({ ...point, value: point.value + 1 })),
    }] })], preferences([instance('vwap')]))
    expect(library.chart.addSeries).toHaveBeenCalledTimes(added)
    expect(lines[1]!.setData).toHaveBeenLastCalledWith([{ time: candles[3]!.openTime / 1000, value: 13 }])
    chart.setIndicators([result('vwap', { series: [{ key: 'vwap', type: 'line', colorIndex: 0,
      points: candles.map(candle => ({ openTime: candle.openTime, value: 11, confirmedAt: candle.closeTime + 1 })),
    }] })], preferences([instance('vwap')]))
    expect(library.series.filter(item => item.type === 'line')).toEqual([lines[0]])
    expect(library.chart.removeSeries).toHaveBeenCalledWith(lines[1])
    chart.setIndicators([vwap], preferences([instance('vwap')]))
    expect(library.series.filter(item => item.type === 'line')).toHaveLength(2)
    chart.setIndicators([], preferences([]))
    expect(library.series).toHaveLength(1)
  })

  it('副图断线段按重排后的当前pane追加，输出删除时释放所有段', () => {
    chart.setCandles(candles, 'initial')
    const complete = result('rsi', { series: [{ key: 'rsi', type: 'line', colorIndex: 0,
      points: candles.map(candle => ({ openTime: candle.openTime, value: 50, confirmedAt: candle.closeTime + 1 })),
    }] })
    chart.setIndicators([complete, result('macd')], preferences([instance('rsi'), instance('macd')]))
    const gap = result('rsi', { series: [{ key: 'rsi', type: 'line', colorIndex: 0,
      points: [candles[0]!, candles[3]!].map(candle => ({ openTime: candle.openTime, value: 50, confirmedAt: candle.closeTime + 1 })),
    }] })
    chart.setIndicators([gap, result('macd')], preferences([instance('macd'), instance('rsi')]))
    expect(library.chart.addSeries).toHaveBeenLastCalledWith('line', expect.any(Object), 2)
    expect(library.series.filter(item => item.type === 'line')).toHaveLength(2)
    chart.setIndicators([result('rsi'), result('macd')], preferences([instance('macd'), instance('rsi')]))
    expect(library.series).toHaveLength(1)
  })

  it('FVG仅在最新图例显示当前状态及确认时间，历史十字线不显示未来区域', () => {
    vi.setSystemTime(epoch + 180_000)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('fvg', { regions: [{
      from: epoch + 120_000, to: epoch + 180_000, lower: 11, upper: 12,
      direction: 'up', confirmedAt: epoch + 180_000, status: 'open',
    }] })], preferences([instance('fvg')]))
    expect(legendTexts()[0]).toContain('11–12 未回填 · 已确认 2023-11-14T22:16:20.000Z')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(legendTexts()[0]).not.toContain('11–12')
    library.emitCrosshair({})
    expect(legendTexts()[0]).toContain('11–12 未回填')
  })

  it('提供 setIndicators，且不通过指标补充基础时间轴', () => {
    expect('setIndicators' in chart).toBe(true)
    chart.setCandles(candles, 'initial')
    chart.setIndicators([result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 1, points }] })], preferences([instance('ma')]))
    const line = library.series.find(item => item.type === 'line')!
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 10 }, { time: (epoch + 60_000) / 1000, value: -2 },
      { time: (epoch + 120_000) / 1000 }, { time: (epoch + 180_000) / 1000 },
    ])
    expect(line.options).toMatchObject({ color: '#abcdef', lineWidth: 2, lastValueVisible: false, priceLineVisible: false })
    expect(library.chart.removeSeries).toHaveBeenCalledOnce()
    expect(library.panes).toHaveLength(1)
  })

  it('成交量归实例所有，负柱和逐点色生效，隐藏和删除移除副图', () => {
    chart.setCandles(candles, 'initial')
    const volume = result('volume', { unit: 'BTC', series: [{ key: 'volume', type: 'histogram', colorIndex: 0,
      negativeColorIndex: 1, points: [...points, { openTime: epoch + 120_000, value: 5, confirmedAt: epoch + 180_000, colorIndex: 2 }] }] })
    chart.setIndicators([volume], preferences([instance('volume')]))
    expect(library.series.filter(item => item.type === 'histogram')).toHaveLength(1)
    const histogram = library.series.find(item => item.type === 'histogram')!
    expect(histogram.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 10, color: '#123456' },
      { time: (epoch + 60_000) / 1000, value: -2, color: '#abcdef' },
      { time: (epoch + 120_000) / 1000, value: 5, color: '#456789' },
    ])
    const formatter = (histogram.options.priceFormat as { formatter: (value: number) => string }).formatter
    expect(formatter(12)).toContain('BTC')
    chart.setIndicators([volume], preferences([instance('volume', { visible: false })]))
    expect(library.panes).toHaveLength(1)
    chart.setIndicators([], preferences([]))
    chart.setCandles(candles, 'latest')
    expect(library.series).toHaveLength(1)
  })

  it('按实例顺序重排 pane，删除前一 pane 后仍用当前索引', () => {
    chart.setCandles(candles, 'initial')
    const outputs = ['macd', 'rsi', 'atr'].map(kind => result(kind as IndicatorKind))
    chart.setIndicators(outputs, preferences(outputs.map(output => instance(output.kind))))
    const macd = library.panes[1]!, rsi = library.panes[2]!, atr = library.panes[3]!
    chart.setIndicators(outputs, preferences([instance('atr'), instance('rsi'), instance('macd')]))
    expect(library.panes).toEqual([library.panes[0], atr, rsi, macd])
    chart.setIndicators(outputs, preferences([instance('rsi'), instance('macd')]))
    expect(library.chart.removePane).toHaveBeenLastCalledWith(1)
    expect(library.panes).toEqual([library.panes[0], rsi, macd])
    expect(rsi.moveTo).toHaveBeenLastCalledWith(1)
  })

  it('纯样式与重排保留视区，不重复投影数值，图表样式保留归属', () => {
    chart.setCandles(candles, 'initial')
    library.emitRange({ from: 0.25, to: 2.5 })
    const ma = result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] })
    chart.setIndicators([ma], preferences([instance('ma')]))
    const line = library.series.find(item => item.type === 'line')!
    line.setData.mockClear(); history.mockClear()
    const styles = preferences([instance('ma', { colors: ['#ff0000'], lineWidth: 4 })])
    chart.setIndicators([ma], { ...styles, chart: { ...styles.chart, timezone: 'local' } })
    expect(line.setData).not.toHaveBeenCalled()
    expect(line.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ color: '#ff0000', lineWidth: 4 }))
    expect(library.timeScale.getVisibleLogicalRange()).toEqual({ from: 0.25, to: 2.5 })
    expect(history).not.toHaveBeenCalled()
    expect(library.chart.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
      layout: { background: { type: 'solid', color: '#ffffff' }, textColor: '#667788', attributionLogo: true },
      grid: { vertLines: { color: '#eeeeee', visible: false }, horzLines: { color: '#eeeeee', visible: true } },
      crosshair: { vertLine: { color: '#778899' }, horzLine: { color: '#778899' } },
    }))
    const format = library.chart.applyOptions.mock.calls.at(-1)![0] as {
      localization: { timeFormatter: (time: number) => string }
      timeScale: { tickMarkFormatter: (time: number, type: TickMarkType) => string }
    }
    expect(format.localization.timeFormatter(epoch / 1000)).toBeTruthy()
    expect(format.timeScale.tickMarkFormatter(epoch / 1000, TickMarkType.Time)).toBeTruthy()
  })

  it('FVG和高周期 K 线连接原生 primitive，移除及卸载完全分离', () => {
    chart.setCandles(candles, 'initial')
    const fvg = result('fvg', { regions: [{ from: epoch - 60_000, to: epoch + 180_000, lower: 10, upper: 12,
      direction: 'up', confirmedAt: epoch + 60_000, status: 'open' }] })
    const htf = result('higher-candles', { candles: [{ candle: candles[0]!, confirmedAt: epoch + 120_000 }] })
    chart.setIndicators([fvg, htf], preferences([instance('fvg'), instance('higher-candles')]))
    const prices = library.series[0]!
    expect(prices.attachPrimitive).toHaveBeenCalledTimes(2)
    expect(library.requestUpdate).toHaveBeenCalled()
    chart.setIndicators([htf], preferences([instance('higher-candles')]))
    expect(prices.detachPrimitive).toHaveBeenCalledOnce()
    chart.dispose()
    expect(prices.detachPrimitive).toHaveBeenCalledTimes(2)
    chart.setIndicators([fvg], preferences([instance('fvg')]))
    expect(prices.attachPrimitive).toHaveBeenCalledTimes(2)
  })

  it('历史前插后重新过滤已存在指标点，数据不变时无需重投影', () => {
    chart.setIndicators([result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] })], preferences([instance('ma')]))
    const line = library.series.find(item => item.type === 'line')!
    expect(line.setData).toHaveBeenLastCalledWith([])
    chart.setCandles(candles, 'initial')
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 10 }, { time: (epoch + 60_000) / 1000, value: -2 },
      { time: (epoch + 120_000) / 1000 }, { time: (epoch + 180_000) / 1000 },
    ])
    line.setData.mockClear()
    chart.setCandles(candles, 'latest')
    expect(line.setData).not.toHaveBeenCalled()
  })

  it('十字线图例保留预热原因、参数、锚点及确认状态', () => {
    chart.setCandles(candles.slice(0, 2), 'initial')
    const outputs = [
      result('ma', { status: 'warming', reason: 'not-enough-data', series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] }),
      result('chandelier', { directions: [
        { openTime: epoch, value: 'up', confirmedAt: epoch + 60_000 },
        { openTime: epoch + 60_000, value: 'down', confirmedAt: epoch + 120_000 },
      ] }),
      result('higher-candles', { candles: [
        { candle: candles[0]!, confirmedAt: epoch + 60_000 }, { candle: candles[1]!, confirmedAt: epoch + 120_000 },
      ] }),
      result('obv', { anchorTime: epoch, unit: 'BTC', series: [{ key: 'obv', type: 'line', colorIndex: 0, points }] }),
    ]
    chart.setIndicators(outputs, preferences([
      instance('ma', { parameters: { period1: 5, period2: 10, period3: 20 } }),
      instance('chandelier'), instance('higher-candles'), instance('obv'),
    ]))
    expect(legendTexts()[0]).toContain('MA (5/10/20) · 预热中 · 计算所需K线不足')
    expect(legendTexts()[0]).toContain('均线1 -2 暂定')
    expect(legendTexts()[1]).toContain('空头 暂定')
    expect(legendTexts()[2]).toContain('收 12 暂定')
    expect(legendTexts(1)[0]).toContain('锚点 2023-11-14T22:13:20.000Z')
    library.emitCrosshair({ time: epoch / 1000 })
    expect(legendTexts()[0]).toContain('均线1 10')
    expect(legendTexts()[0]).not.toContain('暂定')
    expect(legendTexts()[1]).toContain('多头')
    expect(legendTexts()[2]).toContain('已确认')
    library.emitCrosshair({ time: (epoch - 120_000) / 1000 })
    expect(legendTexts()[0]).toContain('均线1 —')
    expect(legendTexts()[1]).not.toContain('多头')
    library.emitCrosshair({ time: (epoch + 240_000) / 1000 })
    expect(legendTexts()[2]).not.toContain('收 12')
    library.emitCrosshair({})
    expect(legendTexts()[0]).toContain('均线1 -2 暂定')
  })

  it('尚未发布的结果保留等待图例和空副图，随后发布真实结果', () => {
    chart.setCandles(candles, 'initial')
    chart.setIndicators([], preferences([instance('rsi'), instance('higher-candles')]))
    expect(legendTexts(1)).toEqual(['RSI · 等待计算'])
    expect(legendTexts()).toEqual(['高周期K线 · 等待计算'])
    chart.setIndicators([result('rsi', { status: 'loading', reason: 'source-pending' })], preferences([instance('rsi')]))
    expect(legendTexts(1)[0]).toContain('RSI · 读取中 · 正在补载')
  })

  it('同一指标的输出曲线移除时释放series，新的点和颜色正确投影', () => {
    chart.setCandles(candles, 'initial')
    const ma = result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 7, points }] })
    chart.setIndicators([ma], preferences([instance('ma')]))
    const line = library.series.find(item => item.type === 'line')!
    expect(line.options.color).toBe('#123456')
    const formatter = (line.options.priceFormat as { formatter: (value: number) => string }).formatter
    expect(formatter(12.5)).toBe('12.5')
    const colored = [{ openTime: epoch, value: 11, confirmedAt: epoch + 60_000, colorIndex: 7 }]
    chart.setIndicators([result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points: colored }] })], preferences([instance('ma')]))
    expect(line.setData).toHaveBeenLastCalledWith([
      { time: epoch / 1000, value: 11, color: '#123456' }, { time: (epoch + 60_000) / 1000 },
      { time: (epoch + 120_000) / 1000 }, { time: (epoch + 180_000) / 1000 },
    ])
    chart.setIndicators([result('ma')], preferences([instance('ma')]))
    expect(library.series).toHaveLength(1)
    expect(library.chart.removeSeries).toHaveBeenLastCalledWith(line)
  })

  it('独立副图保留数值原单位，负柱缺省复用主色', () => {
    chart.setCandles(candles, 'initial')
    chart.setIndicators([
      result('obv', { unit: 'BTC', series: [{ key: 'obv', type: 'line', colorIndex: 0, points }] }),
      result('macd', { series: [{ key: 'histogram', type: 'histogram', colorIndex: 0, points }] }),
    ], preferences([instance('obv'), instance('macd')]))
    const obv = library.series.find(item => item.type === 'line')!
    expect((obv.options.priceFormat as { formatter: (value: number) => string }).formatter(12.5)).toBe('12.5 BTC')
    const histogram = library.series.find(item => item.type === 'histogram')!
    const projected = histogram.setData.mock.calls.at(-1)![0] as readonly { value: number; color: string }[]
    expect(projected[1]).toMatchObject({ value: -2, color: '#123456' })
  })

  it('显示时区只改变Formatter，支持原生的三种时间形式', () => {
    chart.setIndicators([], preferences([]))
    const format = library.chart.applyOptions.mock.calls.at(-1)![0] as {
      localization: { timeFormatter: (time: number | string | { year: number; month: number; day: number }) => string }
    }
    expect(format.localization.timeFormatter(epoch / 1000)).toBe('2023/11/14 22:13')
    expect(format.localization.timeFormatter('2023-11-14')).toBe('2023/11/14 00:00')
    expect(format.localization.timeFormatter({ year: 2023, month: 11, day: 14 })).toBe('2023/11/14 00:00')
    expect(library.series[0]!.setData).not.toHaveBeenCalled()
  })

  it('横轴按刻度粒度显示短标签，十字线保留完整日期时间', () => {
    chart.setIndicators([], preferences([]))
    const format = library.chart.applyOptions.mock.calls.at(-1)![0] as {
      localization: { timeFormatter: (time: Time) => string }
      timeScale: { tickMarkFormatter: (time: Time, type: TickMarkType) => string; tickMarkMaxCharacterLength: number }
    }
    const tick = format.timeScale.tickMarkFormatter
    const time = Date.UTC(2023, 10, 14, 22, 13, 20) / 1000 as UTCTimestamp
    expect(tick(time, TickMarkType.Year)).toBe('2023年')
    expect(tick(time, TickMarkType.Month)).toBe('11月')
    expect(tick(time, TickMarkType.DayOfMonth)).toBe('11/14')
    expect(tick(time, TickMarkType.Time)).toBe('22:13')
    expect(tick(time, TickMarkType.TimeWithSeconds)).toBe('22:13:20')
    expect(tick('2023-11-14', TickMarkType.DayOfMonth)).toBe('11/14')
    expect(tick({ year: 2023, month: 11, day: 14 }, TickMarkType.DayOfMonth)).toBe('11/14')
    expect(format.timeScale.tickMarkMaxCharacterLength).toBe(8)
    expect(format.localization.timeFormatter(time)).toBe('2023/11/14 22:13')
  })

  it('上海本地与UTC标签跨日切换不改变真实时间戳、指标数据和可视范围', () => {
    const NativeDateTimeFormat = Intl.DateTimeFormat
    const formatter = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
      return new NativeDateTimeFormat(locale, { ...options, timeZone: options?.timeZone ?? 'Asia/Shanghai' })
    })
    try {
      chart.setCandles(candles, 'initial')
      library.emitRange({ from: 0.25, to: 2.5 })
      const output = result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] })
      const utc = preferences([instance('ma')])
      chart.setIndicators([output], utc)
      const utcFormat = library.chart.applyOptions.mock.calls.at(-1)![0] as {
        localization: { timeFormatter: (time: Time) => string }
        timeScale: { tickMarkFormatter: (time: Time, type: TickMarkType) => string }
      }
      const line = library.series.find(item => item.type === 'line')!
      const prices = library.series[0]!.setData.mock.calls[0]![0] as readonly { time: number }[]
      const projected = line.setData.mock.calls[0]![0] as readonly { time: number }[]
      expect(prices[0]!.time).toBe(epoch / 1000)
      expect(projected[0]!.time).toBe(epoch / 1000)
      line.setData.mockClear(); library.series[0]!.setData.mockClear()
      chart.setIndicators([output], { ...utc, chart: { ...utc.chart, timezone: 'local' } })
      const localFormat = library.chart.applyOptions.mock.calls.at(-1)![0] as typeof utcFormat
      const time = epoch / 1000 as UTCTimestamp
      expect(localFormat.localization.timeFormatter(time)).toBe('2023/11/15 06:13')
      expect(utcFormat.localization.timeFormatter(time)).toBe('2023/11/14 22:13')
      expect(localFormat.timeScale.tickMarkFormatter(time, TickMarkType.DayOfMonth)).toBe('11/15')
      expect(localFormat.timeScale.tickMarkFormatter(time, TickMarkType.Time)).toBe('06:13')
      expect(utcFormat.timeScale.tickMarkFormatter(time, TickMarkType.Time)).toBe('22:13')
      expect(line.setData).not.toHaveBeenCalled()
      expect(library.series[0]!.setData).not.toHaveBeenCalled()
      expect(library.timeScale.getVisibleLogicalRange()).toEqual({ from: 0.25, to: 2.5 })
      expect(history).not.toHaveBeenCalled()
    } finally { formatter.mockRestore() }
  })

  it('指标模式行情增量与等长滚动均保留基础视区，不恢复旧成交量', () => {
    chart.setCandles(candles, 'initial')
    const ma = result('ma', { series: [{ key: 'ma1', type: 'line', colorIndex: 0, points }] })
    chart.setIndicators([ma], preferences([instance('ma')]))
    const removedVolume = library.chart.removeSeries.mock.calls[0]![0]
    removedVolume.update.mockClear(); removedVolume.setData.mockClear()
    const next = { ...candles[3]!, openTime: epoch + 240_000, closeTime: epoch + 299_999 }
    chart.setCandles([...candles, next], 'latest')
    expect(removedVolume.update).not.toHaveBeenCalled()
    chart.setCandles([...candles.slice(1), next], 'latest')
    expect(removedVolume.setData).not.toHaveBeenCalled()
  })
})
