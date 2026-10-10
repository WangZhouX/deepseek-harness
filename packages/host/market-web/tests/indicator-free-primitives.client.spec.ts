// @vitest-environment jsdom
/** 免费样本图元实际绘制；只替换原生图表坐标和Canvas边界。 */
import { describe, expect, it, vi } from 'vitest'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'
import type { Coordinate, IPrimitivePaneRenderer, SeriesAttachedParameter } from 'lightweight-charts'
import type { IndicatorHeatCell, IndicatorProfile } from '../src/indicators/types.ts'
import { IndicatorFreePrimitive, type IndicatorFreePrimitiveData } from '../src/web/indicator-free-primitives.ts'

const candles: readonly MarketCandle[] = [0, 60_000, 180_000].map(openTime => ({
  openTime, closeTime: openTime + 59_999, open: 2, high: 4, low: 1, close: 3,
  volume: { value: 1, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null,
}))
const cell: IndicatorHeatCell = {
  from: 0, to: 60_000, lower: 1, upper: 3, buy: 3, sell: 2, value: 5, colorIndex: 0, confirmedAt: 60_000,
}
const profile: IndicatorProfile = {
  kind: 'book', from: 90_000, to: 100_000, observedAt: 90_000, unit: 'BTC', levels: [
    { lower: 1, upper: 3, buy: 3, sell: 2, value: 5, colorIndex: 0 },
    { lower: 3, upper: 3, buy: 0, sell: 10, value: 10, colorIndex: 1 },
  ],
}
function data(changes: Partial<IndicatorFreePrimitiveData> = {}): IndicatorFreePrimitiveData {
  return { heatmap: undefined, profile: undefined, candles, colors: ['#00aa00', '#ff0000', '#4455ff'], textColor: '#010203', knownAt: 100_000, ...changes }
}
function surface(width = 240, height = 160) {
  const fills: { x: number; y: number; width: number; height: number; color: string | CanvasGradient | CanvasPattern }[] = []
  const context = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
      fills.push({ x, y, width, height, color: context.fillStyle })
    }),
    fillText: vi.fn(), fillStyle: '' as string | CanvasGradient | CanvasPattern, globalAlpha: 1, font: '',
  }
  type Target = Parameters<IPrimitivePaneRenderer['draw']>[0]
  type Scope = Parameters<Parameters<Target['useMediaCoordinateSpace']>[0]>[0]
  const canvasContext: Partial<CanvasRenderingContext2D> = context
  const scope: Scope = { context: canvasContext as CanvasRenderingContext2D, mediaSize: { width, height } as Scope['mediaSize'] }
  const fixture: Pick<Target, 'useMediaCoordinateSpace'> = { useMediaCoordinateSpace<T>(draw: (scope: Scope) => T): T { return draw(scope) } }
  return { context, fills, target: fixture as Target }
}
function attach(primitive: IndicatorFreePrimitive, nullX = false, nullY = false) {
  const requestUpdate = vi.fn()
  type Scale = ReturnType<SeriesAttachedParameter['chart']['timeScale']>
  const scale: Pick<Scale, 'logicalToCoordinate'> = { logicalToCoordinate: logical => nullX ? null : logical * 60 as Coordinate }
  const chart: Pick<SeriesAttachedParameter['chart'], 'timeScale'> = { timeScale: () => scale as Scale }
  const series: Pick<SeriesAttachedParameter['series'], 'priceToCoordinate'> = { priceToCoordinate: price => nullY ? null : 100 - price * 10 as Coordinate }
  const fixture: Pick<SeriesAttachedParameter, 'chart' | 'series' | 'requestUpdate'> = {
    chart: chart as SeriesAttachedParameter['chart'], series: series as SeriesAttachedParameter['series'], requestUpdate,
  }
  primitive.attached(fixture as SeriesAttachedParameter)
  return requestUpdate
}
function draw(primitive: IndicatorFreePrimitive, target: Parameters<IPrimitivePaneRenderer['draw']>[0]) {
  const view = primitive.paneViews()[0]!
  expect(view.zOrder?.()).toBe('bottom')
  view.renderer()!.draw(target)
}

describe('免费真实样本价格图元', () => {
  it('足迹买卖量分别绘制，放大后显示真实原单位数值', () => {
    const primitive = new IndicatorFreePrimitive(data({ heatmap: { mode: 'footprint', unit: 'BTC', cells: [cell] } }))
    attach(primitive)
    const { fills, context, target } = surface()
    draw(primitive, target)
    expect(fills).toEqual([
      { x: 0, y: 70, width: 30, height: 20, color: '#00aa00' },
      { x: 30, y: 70, width: 30, height: 20, color: '#ff0000' },
    ])
    expect(context.fillText).toHaveBeenCalledWith('3 × 2 BTC', 2, 83, 56)
    expect(context.rect).toHaveBeenCalledWith(0, 0, 240, 160)
    expect(context.clip).toHaveBeenCalledOnce()
    for (const [buy, sell] of [[0, 5], [5, 0]]) {
      primitive.setData(data({ heatmap: { mode: 'footprint', unit: null, cells: [{ ...cell, buy: buy!, sell: sell!, to: 5_000 }] } }))
      const small = surface()
      draw(primitive, small.target)
      expect(small.fills).toHaveLength(1)
      expect(small.context.fillText).not.toHaveBeenCalled()
    }
  })

  it('真实五秒盘口列保留间隔和断档，最新盘口只画最后一组样本', () => {
    const cells = [
      { ...cell, from: 5_000, to: 10_000, confirmedAt: 5_000 },
      { ...cell, from: 20_000, to: 25_000, confirmedAt: 20_000, colorIndex: 1 },
    ]
    const primitive = new IndicatorFreePrimitive(data({ heatmap: { mode: 'liquidity', unit: 'BTC', cells } }))
    attach(primitive)
    const first = surface()
    draw(primitive, first.target)
    expect(first.fills.map(fill => [fill.x, fill.width])).toEqual([[5, 5], [20, 5]])
    primitive.setData(data({ heatmap: { mode: 'depth', unit: 'BTC', cells } }))
    const latest = surface()
    draw(primitive, latest.target)
    expect(latest.fills).toEqual([{ x: 20, y: 70, width: 5, height: 20, color: '#ff0000' }])
  })

  it('非开盘采样时间按不等距基础轴插值，历史截止裁去未来时段', () => {
    const primitive = new IndicatorFreePrimitive(data({ knownAt: 122_000, heatmap: { mode: 'liquidity', unit: null, cells: [
      { ...cell, from: 120_000, to: 125_000, confirmedAt: 120_000 },
      { ...cell, from: 130_000, to: 135_000, confirmedAt: 130_000 },
    ] } }))
    attach(primitive)
    const { fills, target } = surface()
    draw(primitive, target)
    expect(fills).toHaveLength(1)
    expect(fills[0]?.x).toBe(90)
    expect(fills[0]?.width).toBeCloseTo(1)
  })

  it('盘口价格分布限制在右侧宽度，精确挂单价使用最小可见厚度', () => {
    const primitive = new IndicatorFreePrimitive(data({ profile }))
    attach(primitive)
    const { fills, target } = surface()
    draw(primitive, target)
    expect(fills).toEqual([
      { x: 202, y: 70, width: 18, height: 20, color: '#00aa00' },
      { x: 220, y: 70, width: 12, height: 20, color: '#ff0000' },
      { x: 172, y: 69.5, width: 60, height: 1, color: '#ff0000' },
    ])
  })

  it('成交POC整档高亮，TPO和期权按真实值绘单色分布', () => {
    const primitive = new IndicatorFreePrimitive(data({ profile: { ...profile, kind: 'volume', levels: [{ ...profile.levels[0]!, colorIndex: 2 }] } }))
    attach(primitive)
    const poc = surface()
    draw(primitive, poc.target)
    expect(poc.fills).toHaveLength(1)
    expect(poc.fills[0]?.color).toBe('#4455ff')
    for (const kind of ['tpo', 'options'] as const) {
      primitive.setData(data({ profile: { ...profile, kind, unit: null, levels: [{ ...profile.levels[0]!, buy: 0, sell: 0 }] } }))
      const single = surface()
      draw(primitive, single.target)
      expect(single.fills).toHaveLength(1)
      expect(single.fills[0]?.color).toBe('#00aa00')
    }
  })

  it('未挂载、空基础轴、未知历史样本与卸载后均不产生价格图形', () => {
    const primitive = new IndicatorFreePrimitive(data({ profile, heatmap: { mode: 'footprint', unit: null, cells: [cell] } }))
    const before = surface()
    draw(primitive, before.target)
    expect(before.fills).toHaveLength(0)
    primitive.setData(data({ profile }))
    const update = attach(primitive)
    for (const [width, height] of [[0, 160], [240, 0]]) {
      const unavailable = surface(width, height)
      draw(primitive, unavailable.target)
      expect(unavailable.fills).toHaveLength(0)
    }
    primitive.setData(data({ profile, knownAt: 89_999, heatmap: { mode: 'liquidity', unit: null, cells: [{ ...cell, confirmedAt: 100_001 }] } }))
    const unknown = surface()
    draw(primitive, unknown.target)
    expect(unknown.fills).toHaveLength(0)
    primitive.setData(data({ profile, candles: [] }))
    const empty = surface()
    draw(primitive, empty.target)
    expect(empty.fills).toHaveLength(0)
    primitive.detached()
    primitive.setData(data({ profile }))
    const removed = surface()
    draw(primitive, removed.target)
    expect(removed.fills).toHaveLength(0)
    expect(update).toHaveBeenCalledTimes(3)
  })

  it('坐标缺失、价格或时间越界、零量不绘制，单色偏好仍可展示真实买卖量', () => {
    const cases: [Partial<IndicatorFreePrimitiveData>, boolean, boolean][] = [
      [{ heatmap: { mode: 'depth', unit: null, cells: [cell] } }, true, false],
      [{ profile, heatmap: { mode: 'depth', unit: null, cells: [cell] } }, false, true],
      [{ profile: { ...profile, levels: [{ ...profile.levels[0]!, lower: 20, upper: 30 }] }, heatmap: { mode: 'liquidity', unit: null, cells: [{ ...cell, lower: 20, upper: 30 }] } }, false, false],
      [{ profile: { ...profile, levels: [{ ...profile.levels[0]!, lower: -20, upper: -10 }] } }, false, false],
      [{ profile: { ...profile, levels: [{ ...profile.levels[0]!, value: 0, buy: 0, sell: 0 }] }, heatmap: { mode: 'liquidity', unit: null, cells: [{ ...cell, value: 0, buy: 0, sell: 0 }] } }, false, false],
      [{ heatmap: { mode: 'liquidity', unit: null, cells: [{ ...cell, from: 900_000, to: 905_000 }] } }, false, false],
      [{ heatmap: { mode: 'liquidity', unit: null, cells: [{ ...cell, from: -120_000, to: -60_000 }] } }, false, false],
    ]
    for (const [changes, nullX, nullY] of cases) {
      const primitive = new IndicatorFreePrimitive(data(changes))
      attach(primitive, nullX, nullY)
      const { fills, target } = surface()
      draw(primitive, target)
      expect(fills).toHaveLength(0)
    }
    const primitive = new IndicatorFreePrimitive(data({ colors: ['#123456'], profile, heatmap: { mode: 'footprint', unit: null, cells: [cell] } }))
    attach(primitive)
    const { fills, target } = surface()
    draw(primitive, target)
    expect(fills.length).toBeGreaterThan(0)
    expect(fills.every(fill => fill.color === '#123456')).toBe(true)
  })

  it('绘制已经过计算层资源校验的全部单元，不暗中截断合法部署上限', () => {
    const primitive = new IndicatorFreePrimitive(data({
      heatmap: { mode: 'liquidity', unit: null, cells: Array.from({ length: 5001 }, () => cell) },
    }))
    attach(primitive)
    const { fills, target } = surface()
    draw(primitive, target)
    expect(fills).toHaveLength(5001)
    primitive.setData(data({ profile: {
      ...profile, kind: 'tpo', levels: Array.from({ length: 5001 }, () => ({ ...profile.levels[0]!, buy: 0, sell: 0 })),
    } }))
    const horizontal = surface()
    draw(primitive, horizontal.target)
    expect(horizontal.fills).toHaveLength(5001)
  })
})
