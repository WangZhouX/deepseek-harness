// @vitest-environment jsdom
/** 真实几何与绘图生命周期；只替换图表坐标和 Canvas 边界。 */
import { describe, expect, it, vi } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { Coordinate, IPrimitivePaneRenderer, PaneAttachedParameter, SeriesAttachedParameter } from 'lightweight-charts'
import type { IndicatorRegion, IndicatorSegment, IndicatorZone } from '../src/indicators/types.ts'
import { IndicatorLegendPrimitive, IndicatorOverlayPrimitive, IndicatorStructurePrimitive, logicalAtTime, type IndicatorPrimitiveData } from '../src/web/indicator-primitives.ts'

const base: readonly MarketCandle[] = [0, 60_000, 180_000].map(openTime => ({
  openTime, closeTime: openTime + 59_999, open: 2, high: 4, low: 1, close: 3,
  volume: { value: 1, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null,
}))
const region: IndicatorRegion = { from: -60_000, to: 240_000, lower: 1, upper: 3, direction: 'up', confirmedAt: 60_000, status: 'open' }
const segment: IndicatorSegment & { readonly text: string } = {
  id: 'leg', from: 0, to: 60_000, fromValue: 2, toValue: 3, confirmedAt: 60_000, direction: 'up', colorIndex: 0,
  labelKey: 'bullish-divergence', text: '底背离',
}
const zone: IndicatorZone & { readonly text: string } = {
  id: 'zone', from: 0, to: 240_000, lower: 1, upper: 3, kind: 'support', confirmedAt: 60_000,
  strength: 3, updatedAt: 180_000, status: 'invalidated', colorIndex: 1, text: '支撑',
}
function data(changes: Partial<IndicatorPrimitiveData> = {}): IndicatorPrimitiveData {
  return { regions: [], candles: [], baseCandles: base, colors: ['#123456', '#abcdef'], lineWidth: 2, now: 100_000, ...changes }
}
function surface(width = 20, height = 100) {
  const context = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    fillRect: vi.fn(), strokeRect: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
    setLineDash: vi.fn(), fillText: vi.fn(), lineWidth: 0, globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '',
  }
  type Target = Parameters<IPrimitivePaneRenderer['draw']>[0]
  type MediaScope = Parameters<Parameters<Target['useMediaCoordinateSpace']>[0]>[0]
  const canvasContext: Partial<CanvasRenderingContext2D> = context
  const scope: MediaScope = {
    context: canvasContext as CanvasRenderingContext2D, mediaSize: { width, height } as MediaScope['mediaSize'],
  }
  const fixture: Pick<Target, 'useMediaCoordinateSpace'> = {
    useMediaCoordinateSpace<T>(draw: (scope: MediaScope) => T): T { return draw(scope) },
  }
  const target = fixture as Target
  return { context, target }
}
function attach(primitive: IndicatorOverlayPrimitive, nullX = false, nullY = false) {
  const requestUpdate = vi.fn()
  type TimeScale = ReturnType<SeriesAttachedParameter['chart']['timeScale']>
  const x = vi.fn<TimeScale['logicalToCoordinate']>(logical => nullX ? null : logical * 10 as Coordinate)
  const y = vi.fn<SeriesAttachedParameter['series']['priceToCoordinate']>(price => nullY ? null : 100 - price * 10 as Coordinate)
  const timeScale: Pick<TimeScale, 'logicalToCoordinate'> = { logicalToCoordinate: x }
  const chart: Pick<SeriesAttachedParameter['chart'], 'timeScale'> = { timeScale: () => timeScale as TimeScale }
  const series: Pick<SeriesAttachedParameter['series'], 'priceToCoordinate'> = { priceToCoordinate: y }
  const fixture: Pick<SeriesAttachedParameter, 'chart' | 'series' | 'requestUpdate'> = {
    chart: chart as SeriesAttachedParameter['chart'], series: series as SeriesAttachedParameter['series'], requestUpdate,
  }
  primitive.attached(fixture as SeriesAttachedParameter)
  return { requestUpdate, x, y }
}
function draw(primitive: IndicatorOverlayPrimitive, target: Parameters<IPrimitivePaneRenderer['draw']>[0]) {
  const view = primitive.paneViews()[0]!
  expect(view.zOrder?.()).toBe('bottom')
  view.renderer()!.draw(target)
}

describe('指标源时间映射', () => {
  it('不新增轴点，按已有不等距开盘时间插值并允许边界外裁剪', () => {
    expect(logicalAtTime([], 0)).toBeNull()
    expect(logicalAtTime(base, 0)).toBe(0)
    expect(logicalAtTime(base, 60_000)).toBe(1)
    expect(logicalAtTime(base, 120_000)).toBe(1.5)
    expect(logicalAtTime(base, -60_000)).toBe(-1)
    expect(logicalAtTime(base, 240_000)).toBe(3)
    expect(logicalAtTime([base[0]!], 30_000)).toBe(0.5)
  })
})

describe('FVG与高周期原生图元', () => {
  it('背离连接每段独立起止，不连接其他事件，标签与颜色跟随对应实例', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ now: 300_000, segments: [
      segment, { ...segment, id: 'second', from: 180_000, to: 240_000, fromValue: 3, toValue: 1, colorIndex: 1, text: '顶背离' },
    ] }))
    attach(primitive)
    const { context, target } = surface(40)
    draw(primitive, target)
    expect(context.moveTo.mock.calls).toEqual([[0, 80], [20, 70]])
    expect(context.lineTo.mock.calls).toEqual([[10, 70], [30, 90]])
    expect(context.stroke).toHaveBeenCalledTimes(2)
    expect(context.fillText).toHaveBeenCalledWith('底背离', 5, 71, 40)
    expect(context.fillText).toHaveBeenCalledWith('顶背离', 25, 76, 40)
    expect(context.strokeStyle).toBe('#abcdef')
  })

  it('固定支撑阻力带按真实确认时刻绘制，不提前采用未来失效状态', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ zones: [zone] }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).toHaveBeenCalledWith(0, 70, 20, 20)
    expect(context.globalAlpha).toBe(0.6)
    expect(context.setLineDash).toHaveBeenLastCalledWith([])
    expect(context.fillText).toHaveBeenCalledWith('支撑', 3, 82, 17)
    primitive.setData(data({ now: 300_000, zones: [zone] }))
    draw(primitive, target)
    expect(context.setLineDash).toHaveBeenLastCalledWith([4, 3])
    expect(context.globalAlpha).toBe(0.25)
    expect(context.strokeStyle).toBe('#abcdef')
  })

  it('段的缩放只合并当前可视交点，未确认段和区域不扩大价格范围', () => {
    const primitive = new IndicatorOverlayPrimitive(data({
      segments: [{ ...segment, from: -60_000, to: 240_000, fromValue: 0, toValue: 8 }], zones: [{ ...zone, confirmedAt: 200_000 }],
    }))
    expect(primitive.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 2, maxValue: 6 } })
    expect(primitive.autoscaleInfo(5, 6)).toBeNull()
    primitive.setData(data({ zones: [zone], segments: [{ ...segment, confirmedAt: 200_000 }] }))
    expect(primitive.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 1, maxValue: 3 } })
    primitive.setData(data({ segments: [{ ...segment, from: 60_000, to: 60_000 }] }))
    expect(primitive.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 2, maxValue: 3 } })
    primitive.setData(data({ segments: [segment], zones: [zone], baseCandles: [] }))
    expect(primitive.autoscaleInfo(0, 2)).toBeNull()
  })

  it('未确认、轴外或缺少坐标的事件几何不绘制，单色偏好复用主色', () => {
    const cases: [IndicatorPrimitiveData, boolean, boolean][] = [
      [data({ segments: [segment], zones: [zone] }), true, false],
      [data({ segments: [segment], zones: [zone] }), false, true],
      [data({ segments: [{ ...segment, confirmedAt: 200_000 }], zones: [{ ...zone, confirmedAt: 200_000 }] }), false, false],
      [data({ segments: [{ ...segment, from: 300_000, to: 360_000 }], zones: [{ ...zone, from: 300_000, to: 360_000 }] }), false, false],
      [data({ zones: [{ ...zone, lower: 20, upper: 30 }], segments: [{ ...segment, fromValue: 20, toValue: 30 }] }), false, false],
      [data({ segments: [{ ...segment, from: -180_000, to: -120_000 }] }), false, false],
      [data({ segments: [{ ...segment, fromValue: -20, toValue: -30 }] }), false, false],
    ]
    for (const [input, nullX, nullY] of cases) {
      const primitive = new IndicatorOverlayPrimitive(input)
      attach(primitive, nullX, nullY)
      const { context, target } = surface()
      draw(primitive, target)
      expect(context.stroke).not.toHaveBeenCalled()
      expect(context.fillRect).not.toHaveBeenCalled()
    }
    const primitive = new IndicatorOverlayPrimitive(data({ colors: ['#123456'], zones: [{ ...zone, colorIndex: 9 }], segments: [{ ...segment, colorIndex: 9 }] }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.strokeStyle).toBe('#123456')
  })

  it('一目云沿既有时间轴只填充多空色，不描边或注入轴点', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ regionStyle: 'cloud', regions: [
      region, { ...region, direction: 'down', status: 'filled' },
    ] }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).toHaveBeenCalledTimes(2)
    expect(context.fillRect).toHaveBeenCalledWith(0, 70, 20, 20)
    expect(context.fillStyle).toBe('#abcdef')
    expect(context.globalAlpha).toBe(0.14)
    expect(context.strokeRect).not.toHaveBeenCalled()
    expect(primitive.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 1, maxValue: 3 } })
  })

  it('未挂载或移除后不绘制，更新仅请求原生重绘', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ regions: [region] }))
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).not.toHaveBeenCalled()
    primitive.setData(data())
    const { requestUpdate } = attach(primitive)
    expect(requestUpdate).toHaveBeenCalledOnce()
    primitive.setData(data({ regions: [region] }))
    expect(requestUpdate).toHaveBeenCalledTimes(2)
    primitive.detached()
    primitive.setData(data())
    draw(primitive, target)
    expect(context.fillRect).not.toHaveBeenCalled()
    expect(requestUpdate).toHaveBeenCalledTimes(2)
  })

  it('FVG按源区间裁剪，采用多空色和回填状态透明度', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ regions: [region,
      { ...region, direction: 'down', status: 'touched' }, { ...region, status: 'filled' },
    ] }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).toHaveBeenCalledTimes(3)
    expect(context.fillRect).toHaveBeenCalledWith(0, 70, 20, 20)
    expect(context.strokeRect).toHaveBeenCalledWith(0, 70, 20, 20)
    expect(context.strokeStyle).toBe('#123456')
    expect(context.lineWidth).toBe(2)
    expect(context.restore).toHaveBeenCalledOnce()
  })

  it('高周期K线按真实时段绘制蜡烛和影线，暂定柱使用虚线', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ candles: [
      { candle: { ...base[0]!, openTime: -60_000, closeTime: 239_999 }, confirmedAt: 240_000 },
      { candle: { ...base[0]!, close: 1 }, confirmedAt: 60_000 },
      { candle: { ...base[0]!, close: 2 }, confirmedAt: 60_000 },
    ] }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).toHaveBeenCalledTimes(3)
    expect(context.moveTo).toHaveBeenCalledWith(10, 60)
    expect(context.lineTo).toHaveBeenCalledWith(10, 90)
    expect(context.setLineDash).toHaveBeenCalledWith([4, 3])
    expect(context.setLineDash).toHaveBeenCalledWith([])
    expect(context.fillRect.mock.calls.at(-1)?.[3]).toBe(1)
  })

  it('缺少坐标、空数据、越界区间和画布外高周期柱不会产生错误图形', () => {
    const cases: [IndicatorPrimitiveData, boolean, boolean][] = [
      [data({ regions: [region], candles: [{ candle: base[0]!, confirmedAt: 0 }] }), true, false],
      [data({ regions: [region], candles: [{ candle: base[0]!, confirmedAt: 0 }] }), false, true],
      [data({ regions: [region], candles: [{ candle: base[0]!, confirmedAt: 0 }], baseCandles: [] }), false, false],
      [data({
        regions: [{ ...region, from: 300_000, to: 360_000 }],
        candles: [{ candle: { ...base[0]!, openTime: 300_000, closeTime: 359_999 }, confirmedAt: 0 }],
      }), false, false],
      [data({ regions: [{ ...region, lower: 20, upper: 30 }] }), false, false],
    ]
    for (const [input, nullX, nullY] of cases) {
      const primitive = new IndicatorOverlayPrimitive(input)
      attach(primitive, nullX, nullY)
      const { context, target } = surface()
      draw(primitive, target)
      expect(context.fillRect).not.toHaveBeenCalled()
    }
  })

  it('可视价格范围只包含与当前逻辑范围相交的源数据', () => {
    const primitive = new IndicatorOverlayPrimitive(data({ regions: [region], candles: [{ candle: base[0]!, confirmedAt: 0 }] }))
    expect(primitive.autoscaleInfo(0, 2)).toEqual({ priceRange: { minValue: 1, maxValue: 4 } })
    expect(primitive.autoscaleInfo(10, 20)).toBeNull()
    primitive.setData(data({ baseCandles: [], regions: [region], candles: [{ candle: base[0]!, confirmedAt: 0 }] }))
    expect(primitive.autoscaleInfo(0, 1)).toBeNull()
  })

  it('单色偏好安全复用主色绘制空头区域和下跌源K线', () => {
    const primitive = new IndicatorOverlayPrimitive(data({
      colors: ['#123456'], regions: [{ ...region, direction: 'down' }],
      candles: [{ candle: { ...base[0]!, close: 1 }, confirmedAt: 60_000 }],
    }))
    attach(primitive)
    const { context, target } = surface()
    draw(primitive, target)
    expect(context.fillRect).toHaveBeenCalledTimes(2)
    expect(context.strokeStyle).toBe('#123456')
  })
})

describe('随原生pane同步的图例', () => {
  it('结构面板固定在主图右上角并服从裁剪、颜色和原生卸载生命周期', () => {
    const primitive = new IndicatorStructurePrimitive([{ text: '结构面板', color: '#123456' }], '#ffffff')
    primitive.setRows([{ text: '结构面板', color: '#123456' }], '#ffffff')
    const requestUpdate = vi.fn()
    const chart: Pick<PaneAttachedParameter['chart'], 'applyOptions'> = { applyOptions: vi.fn() }
    const attachment: PaneAttachedParameter = { chart: chart as PaneAttachedParameter['chart'], requestUpdate }
    primitive.attached(attachment)
    primitive.setRows([{ text: '结构面板', color: '#123456' }, { text: '1小时 · 多头', color: '#abcdef' }], '#eeeeee')
    const { context, target } = surface(200, 100)
    const view = primitive.paneViews()[0]!
    expect(view.zOrder?.()).toBe('top')
    view.renderer()!.draw(target)
    expect(context.fillRect).toHaveBeenCalledWith(8, 8, 184, 48)
    expect(context.fillText).toHaveBeenCalledWith('1小时 · 多头', 16, 43, 168)
    expect(context.fillStyle).toBe('#abcdef')
    expect(requestUpdate).toHaveBeenCalledTimes(2)
    for (const [width, height] of [[10, 100], [100, 10]]) {
      const small = surface(width, height)
      view.renderer()!.draw(small.target)
      expect(small.context.fillRect).not.toHaveBeenCalled()
    }
    primitive.detached()
    primitive.setRows([], '#ffffff')
    expect(requestUpdate).toHaveBeenCalledTimes(2)
  })

  it('挂载和文字更新请求重绘，分行展示，移除后不再持有更新回调', () => {
    const primitive = new IndicatorLegendPrimitive('MA 5\nRSI 14', '#123456')
    const requestUpdate = vi.fn()
    primitive.setText('RSI 14', '#123456')
    const fixture: Pick<PaneAttachedParameter, 'requestUpdate'> = { requestUpdate }
    primitive.attached(fixture as PaneAttachedParameter)
    primitive.setText('MA 5\nRSI 14', '#abcdef')
    const { context, target } = surface(200, 100)
    const view = primitive.paneViews()[0]!
    expect(view.zOrder?.()).toBe('top')
    view.renderer()!.draw(target)
    expect(context.fillText).toHaveBeenCalledWith('MA 5', 8, 16, 184)
    expect(context.fillText).toHaveBeenCalledWith('RSI 14', 8, 32, 184)
    expect(context.fillStyle).toBe('#abcdef')
    expect(requestUpdate).toHaveBeenCalledTimes(2)
    primitive.detached()
    primitive.setText('', '#ffffff')
    expect(requestUpdate).toHaveBeenCalledTimes(2)
  })
})
