/** 模型查询保留公式数值、确认时间和完整有界输出，缺失值不补零。 */
import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, valueSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import type { MarketCandle, MarketCandles, MarketDepthHistory } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import { projectIndicatorQueryResult } from '../src/indicator-query-project.ts'
import { INDICATOR_QUERY_SCHEMA } from '../src/indicator-query-schema.ts'
import type { IndicatorQueryBundle } from '../src/indicator-query-types.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorResult } from '../src/indicators/types.ts'

const minute = 60_000
const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const volume: IndicatorInstance = { ...style, kind: 'volume', parameters: {} }

function candle(index: number, close = index + 10): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: close - 1,
    high: close + 2, low: close - 2, close, volume: { value: 2, kind: 'base-asset', unit: 'BTC' },
    quoteVolume: null, baseVolume: null }
}

function frame(candles: readonly MarketCandle[], fields: Partial<IndicatorFrame> = {}): IndicatorFrame {
  const observedAt = fields.now ?? 3 * minute
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm',
    symbol: 'BTCUSDT', pair: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
    contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract, candles,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: minute, error: null }, updatedAt: observedAt },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: 3 * minute, generation: 1, ...fields }
}

function result(fields: Partial<IndicatorResult> = {}): IndicatorResult {
  return { algorithmVersion: 1, kind: 'volume', placement: 'pane', status: 'ready', reason: null,
    series: [], regions: [], candles: [], directions: [], unit: 'BTC', anchorTime: null, ...fields }
}

function fullResult(): IndicatorResult {
  return result({
    series: [{ key: 'volume', type: 'histogram', colorIndex: 0, negativeColorIndex: 1,
      points: [0, 1, 2].map(index => ({ openTime: index * minute, value: index + 1, confirmedAt: (index + 1) * minute })) }],
    directions: [0, 1, 2].map(index => ({ openTime: index * minute, value: 'up', confirmedAt: (index + 1) * minute })),
    regions: [0, 1, 2].map(index => ({ from: index * minute, to: (index + 1) * minute, lower: 1, upper: 2,
      direction: 'up', status: 'open', confirmedAt: (index + 1) * minute })),
    candles: [0, 1, 2].map(index => ({ candle: candle(index), confirmedAt: (index + 1) * minute })),
    markers: [0, 1, 2].map(index => ({ id: `m${index}`, openTime: index * minute, value: index + 1,
      confirmedAt: (index + 1) * minute, labelKey: 'buy', direction: 'up', colorIndex: 0 })),
    segments: [0, 1, 2].map(index => ({ id: `s${index}`, from: index * minute, to: (index + 1) * minute,
      fromValue: 1, toValue: 2, confirmedAt: (index + 1) * minute, labelKey: 'trend-support', direction: 'up', colorIndex: 0 })),
    zones: [0, 1, 2].map(index => ({ id: `z${index}`, from: index * minute, to: (index + 1) * minute,
      lower: 1, upper: 2, kind: 'support', confirmedAt: (index + 1) * minute, strength: 2,
      updatedAt: (index + 1) * minute, status: 'active', colorIndex: 0 })),
    structure: [{ interval: '1h', status: 'warming', points: [0, 1, 2].map(index => ({ openTime: index * minute,
      trend: 'neutral', confirmedAt: (index + 1) * minute })) }],
    heatmap: { mode: 'footprint', unit: 'BTC', cells: [0, 1, 2].map(index => ({ from: index * minute,
      to: (index + 1) * minute, lower: 1, upper: 2, buy: 3, sell: 4, value: -1, colorIndex: 0, confirmedAt: (index + 1) * minute })) },
    profile: { kind: 'volume', from: 0, to: 3 * minute, observedAt: 3 * minute, unit: 'BTC',
      levels: [0, 1, 2].map(index => ({ lower: index, upper: index + 1, value: index + 3, buy: 1, sell: index + 2, colorIndex: 0 })) },
    summaries: [0, 1, 2].map(index => ({ key: 'volume', value: index + 1, unit: 'BTC', observedAt: (index + 1) * minute })),
  })
}

describe('指标模型结果投影', () => {
  it('MACD、BOLL和KDJ的全部固定曲线保留引擎原始数值和已解析参数', () => {
    const input = frame([0, 1, 2, 3, 4, 5].map(index => candle(index, [1, 2, 3, 8, 4, 6][index])))
    const instances: IndicatorInstance[] = [
      { ...style, kind: 'macd', parameters: { fast: 2, slow: 3, signal: 2 } },
      { ...style, kind: 'boll', parameters: { period: 3, multiplier: 2 } },
      { ...style, kind: 'kdj', parameters: { period: 2, k: 3, d: 3 } },
    ]
    const raw = createIndicatorEngine({ maxCandles: 20, warmupCandles: 10, maxRegions: 10 }).calculate(input, instances)
    for (const [index, instance] of instances.entries()) {
      const original = raw[index]!
      const value = projectIndicatorQueryResult(original, instance, input, 1, false)
      expect(value).toMatchObject({ id: instance.kind, algorithmVersion: 1, status: original.status, reason: original.reason,
        unit: original.unit, anchorTime: original.anchorTime })
      expect(value.resolvedParameters).toEqual(Object.entries(instance.parameters).map(([name, parameter]) => ({ name, value: parameter })))
      expect(value.data.series.map(series => series.key)).toEqual(original.series.map(series => series.key))
      for (const [curve, series] of value.data.series.entries()) {
        expect(series.points.items.map(point => ({ openTime: point.openTime, value: point.value, confirmedAt: point.confirmedAt })))
          .toEqual(original.series[curve]!.points.slice(-1))
        expect(series.points.total).toBe(original.series[curve]!.points.length)
      }
    }
  })

  it('普通形成柱按真实收盘时刻确认，筛选不会被当作资源截断', () => {
    const input = frame([candle(0), candle(1)], { now: 2 * minute - 1 })
    const raw = createIndicatorEngine({ maxCandles: 20, warmupCandles: 10, maxRegions: 10 }).calculate(input, [volume])[0]!
    const all = projectIndicatorQueryResult(raw, volume, input, 10, false)
    expect(all.data.series[0]!.points.items.map(point => [point.confirmed, point.candleClosed])).toEqual([[true, true], [false, false]])
    const confirmed = projectIndicatorQueryResult(raw, volume, input, 10, true)
    expect(confirmed.data.series[0]!.points).toMatchObject({ total: 1, truncated: false, items: [{ openTime: 0 }] })
    expect(confirmed.truncated).toBe(false)
    expect(projectIndicatorQueryResult(raw, volume, { ...input, now: 2 * minute }, 10, true).data.series[0]!.points.total).toBe(2)
  })

  it('一目均衡表形成时间与未来、过去目标柱收盘状态独立', () => {
    const input = frame([candle(2)], { history: [candle(0)], now: 2 * minute + 100 })
    const instance: IndicatorInstance = { ...style, kind: 'ichimoku', parameters: { conversion: 1, base: 1, span: 1, displacement: 2 } }
    const raw = result({ kind: 'ichimoku', series: [
      { key: 'senkouA', type: 'line', colorIndex: 0, points: [{ openTime: 2 * minute, value: 5, confirmedAt: minute },
        { openTime: 4 * minute, value: 6, confirmedAt: 2 * minute }] },
      { key: 'chikou', type: 'line', colorIndex: 1, points: [{ openTime: 0, value: 10, confirmedAt: 3 * minute }] },
    ] })
    const all = projectIndicatorQueryResult(raw, instance, input, 10, false)
    expect(all.data.series[0]!.points.items.map(point => [point.confirmed, point.candleClosed])).toEqual([[true, false], [true, null]])
    expect(all.data.series[1]!.points.items[0]).toMatchObject({ confirmed: false, candleClosed: true })
    const confirmed = projectIndicatorQueryResult(raw, instance, input, 10, true)
    expect(confirmed.data.series[0]!.points.total).toBe(2)
    expect(confirmed.data.series[1]!.points).toEqual({ items: [], total: 0, truncated: false })
    expect(confirmed.truncated).toBe(false)
  })

  it('Squeeze的挤压、释放和中性状态保留原始逐点分类，普通线缺省分类为null', () => {
    const instance: IndicatorInstance = { ...style, kind: 'squeeze',
      parameters: { period: 2, multiplier: 2, kcPeriod: 2, kcMultiplier: 1.5 } }
    const fixtures = [
      { closes: [10, 10], spread: 2, colorIndex: 4 },
      { closes: [1, 10], spread: 0, colorIndex: 5 },
      { closes: [10, 10], spread: 0, colorIndex: 6 },
    ]
    for (const fixture of fixtures) {
      const input = frame(fixture.closes.map((close, index) => ({ ...candle(index, close),
        high: close + fixture.spread, low: close - fixture.spread })))
      const raw = createIndicatorEngine({ maxCandles: 20, warmupCandles: 10, maxRegions: 10 }).calculate(input, [instance])[0]!
      const point = raw.series.find(series => series.key === 'squeeze-state')!.points.at(-1)!
      expect(point).toMatchObject({ value: 0, colorIndex: fixture.colorIndex })
      const value = projectIndicatorQueryResult(raw, instance, input, 10, true)
      expect(value.data.series.find(series => series.key === 'squeeze-state')!.points.items.at(-1))
        .toMatchObject({ value: 0, colorIndex: fixture.colorIndex })
    }
    const plain = result({ series: [{ key: 'volume', type: 'histogram', colorIndex: 0,
      points: [{ openTime: 0, value: 1, confirmedAt: minute }] }] })
    expect(projectIndicatorQueryResult(plain, volume, frame([candle(0)]), 10, false).data.series[0]!.points.items[0])
      .toMatchObject({ colorIndex: null })
  })

  it('辅助来源的更晚确认时刻不能将基础缓存中的形成柱晋升为收盘', () => {
    const input = frame([candle(1)], { now: 3 * minute })
    const cached = { ...input, market: { ...input.market, updatedAt: minute + 100 } }
    const raw = result({ series: [{ key: 'book-imbalance', type: 'histogram', colorIndex: 0,
      points: [{ openTime: minute, value: 1, confirmedAt: 2 * minute + 100 }] }] })
    expect(projectIndicatorQueryResult(raw, volume, cached, 10, true).data.series[0]!.points.items[0])
      .toMatchObject({ confirmed: true, candleClosed: false })
  })

  it('高周期缓存没有来源观察时刻时不宣称已经收盘', () => {
    const raw = result({ candles: [{ candle: candle(0), confirmedAt: minute }] })
    const value = projectIndicatorQueryResult(raw, volume, frame([candle(0)], { now: 3 * minute }), 10, true)
    expect(value.data.candles.items[0]).toMatchObject({ confirmed: true, candleClosed: null })
  })

  it('高周期蜡烛按精确匹配来源的实际观察时刻区分闭合采集和形成缓存', () => {
    const instance: IndicatorInstance = { ...style, kind: 'higher-candles', parameters: { period: '1h' } }
    const higher = { ...candle(0), closeTime: 60 * minute - 1 }
    const raw = result({ kind: 'higher-candles', candles: [{ candle: higher, confirmedAt: 60 * minute }] })
    const other = { interval: '4h', status: 'ready', error: null, observedAt: 300 * minute,
      candles: [{ ...higher, closeTime: 240 * minute - 1 }] } as const
    for (const [observedAt, candleClosed] of [[59 * minute, false], [60 * minute, true]] as const) {
      const source = { interval: '1h', status: 'ready', error: null, observedAt, candles: [higher] } as const
      const input = frame([candle(0)], { now: 90 * minute, sources: [other, source] })
      expect(projectIndicatorQueryResult(raw, instance, input, 10, false).data.candles.items[0])
        .toMatchObject({ confirmed: true, candleClosed })
    }
    const input = frame([candle(0)], { now: 90 * minute, sources: [other] })
    expect(projectIndicatorQueryResult(raw, instance, input, 10, false).data.candles.items[0])
      .toMatchObject({ confirmed: true, candleClosed: null })
  })

  it('逐项求值时钟与基础、预热及所用高周期的真实诊断分别保留', () => {
    const instance: IndicatorInstance = { ...style, kind: 'mtf-macd', parameters: { timeframe: '1h', fast: 2, slow: 3, signal: 2 } }
    const input = frame([candle(0)], { now: 11 * minute, historyStatus: 'error', historyError: '预热分页原始错误',
      sources: [{ interval: '1h', status: 'error', error: '高周期代理ETIMEDOUT', observedAt: 9 * minute, candles: [] },
        { interval: '4h', status: 'error', error: '其他指标来源失败', observedAt: 8 * minute, candles: [] }] })
    const value = projectIndicatorQueryResult(result({ kind: 'mtf-macd', status: 'error', reason: 'source-error' }),
      instance, { ...input, market: { ...input.market, updatedAt: 12 * minute } }, 10, true)
    expect(value.evaluatedAt).toBe(11 * minute)
    expect(value.sources).toEqual([
      { role: 'base', product: 'usdm', symbol: 'BTCUSDT', interval: '1m', underlying: null,
        status: 'ready', error: null, observedAt: 12 * minute },
      { role: 'history', product: 'usdm', symbol: 'BTCUSDT', interval: '1m', underlying: null,
        status: 'error', error: '预热分页原始错误', observedAt: null },
      { role: 'higher', product: 'usdm', symbol: 'BTCUSDT', interval: '1h', underlying: null,
        status: 'error', error: '高周期代理ETIMEDOUT', observedAt: 9 * minute },
    ])
  })

  it('辅助来源空数据失败仍保留本次真实参考合约身份和错误，不混入其他指标来源', () => {
    const instance: IndicatorInstance = { ...style, kind: 'smt-divergence', parameters: {
      peerSymbol: 'ETHUSDT', left: 2, right: 2, minSeparation: 2, maxSeparation: 20,
    } }
    const depth: MarketDepthHistory = { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
      sampleIntervalMs: minute, startedAt: 0, updatedAt: 10 * minute, snapshots: [
        { product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', observedAt: minute,
          exchangeTime: null, updateId: 1 as MarketDepthHistory['snapshots'][number]['updateId'], bids: [], asks: [] },
      ] }
    const input = frame([candle(0)], { supplemental: {
      reference: { status: 'error', data: null, error: 'ETHUSDT参考K线读取超时', generation: 0 },
      depth: { status: 'error', data: depth, error: '无关盘口失败', generation: 0 },
    } })
    const value = projectIndicatorQueryResult(result({ kind: 'smt-divergence', status: 'error', reason: 'source-error' }),
      instance, input, 10, true)
    expect(value.sources.map(source => source.role)).toEqual(['base', 'history', 'reference'])
    expect(value.sources.at(-1)).toEqual({ role: 'reference', product: 'usdm', symbol: 'ETHUSDT', interval: '1m',
      underlying: null, status: 'error', error: 'ETHUSDT参考K线读取超时', observedAt: null })
    const book: IndicatorInstance = { ...style, kind: 'large-orders', parameters: { threshold: 1000 } }
    expect(projectIndicatorQueryResult(result({ kind: 'large-orders' }), book, input, 10, false).sources.at(-1))
      .toMatchObject({ role: 'depth', observedAt: minute })
    const empty = { ...input, supplemental: { depth: { status: 'ready', data: { ...depth, snapshots: [] },
      error: null, generation: 0 } } } as const
    expect(projectIndicatorQueryResult(result({ kind: 'large-orders' }), book, empty, 10, false).sources.at(-1))
      .toMatchObject({ role: 'depth', observedAt: null })
  })

  it('期权失败身份使用真实基础标的且没有合约symbol，成功观察时间取真实链元数据', () => {
    const instance: IndicatorInstance = { ...style, kind: 'max-pain', parameters: { expiryRank: 1 } }
    const failed = frame([candle(0)], { supplemental: { options: {
      status: 'unavailable', data: null, error: '真实期权链不可用', generation: 0,
    } } })
    expect(projectIndicatorQueryResult(result({ kind: 'max-pain', status: 'unavailable' }), instance, failed, 10, true).sources.at(-1))
      .toEqual({ role: 'options', product: 'options', symbol: null, interval: null, underlying: 'BTC',
        status: 'unavailable', error: '真实期权链不可用', observedAt: null })
    const ready = frame([candle(0)], { now: 10 * minute, supplemental: { options: { status: 'ready', error: null, generation: 0,
      data: { underlying: 'BTC', quoteAsset: 'USDT', expiryDate: 100 * minute, contracts: [], observedAt: 9 * minute },
    } } })
    const value = projectIndicatorQueryResult(result({ kind: 'max-pain' }), instance, ready, 10, false)
    expect(value.evaluatedAt).toBe(10 * minute)
    expect(value.sources.at(-1)).toMatchObject({ role: 'options', underlying: 'BTC', observedAt: 9 * minute })
  })

  it('每类事件、方向、结构和蜡烛独立保留最近N条及真实总量', () => {
    const input = frame([candle(0), candle(1), candle(2)])
    const value = projectIndicatorQueryResult(fullResult(), volume, input, 2, false)
    for (const collection of [value.data.regions, value.data.candles, value.data.directions, value.data.markers,
      value.data.segments, value.data.zones, value.data.summaries, value.data.structure[0]!.points]) {
      expect(collection.items).toHaveLength(2)
      expect(collection).toMatchObject({ total: 3, truncated: true })
    }
    expect(value.data.markers.items.map(marker => marker.id)).toEqual(['m1', 'm2'])
    expect(value.data.segments.items[0]).toMatchObject({ fromValue: 1, toValue: 2, labelKey: 'trend-support', direction: 'up', confirmed: true })
    expect(value.data.zones.items[0]).toMatchObject({ kind: 'support', strength: 2, updatedAt: 2 * minute, status: 'active' })
    expect(value.data.structure[0]).toMatchObject({ interval: '1h', status: 'warming' })
    expect(value.data.candles.items[0]!.candle).toMatchObject({ quoteVolume: null, baseVolume: null,
      takerBuyVolume: null, takerBuyQuoteVolume: null })
    expect(value.truncated).toBe(true)
  })

  it('热图和分布保留价格、买卖量、单位、可知时刻及各自截断总量', () => {
    const value = projectIndicatorQueryResult(fullResult(), volume, frame([candle(0), candle(1), candle(2)]), 2, true)
    expect(value.data.heatmap).toMatchObject({ mode: 'footprint', unit: 'BTC', cells: { total: 3, truncated: true } })
    expect(value.data.heatmap!.cells.items[0]).toMatchObject({ lower: 1, upper: 2, buy: 3, sell: 4, value: -1, confirmedAt: 2 * minute,
      confirmed: true, candleClosed: true })
    expect(value.data.profile).toMatchObject({ kind: 'volume', from: 0, to: 3 * minute, observedAt: 3 * minute, unit: 'BTC',
      confirmed: true, candleClosed: null, levels: { total: 3, truncated: true } })
    expect(value.data.profile!.levels.items[0]).toMatchObject({ lower: 1, upper: 2, value: 4, buy: 1, sell: 3,
      confirmed: true, candleClosed: null })
    expect(value.truncated).toBe(true)
  })

  it('确认筛选应用于全部事件及observedAt集合，筛选省略不计资源截断', () => {
    const value = projectIndicatorQueryResult(fullResult(), volume, frame([candle(0), candle(1), candle(2)], { now: minute }), 1, true)
    for (const collection of [value.data.regions, value.data.candles, value.data.directions, value.data.markers,
      value.data.segments, value.data.zones, value.data.summaries, value.data.structure[0]!.points, value.data.heatmap!.cells]) {
      expect(collection).toMatchObject({ total: 1, truncated: false })
    }
    expect(value.data.profile).toBeNull()
    expect(value.truncated).toBe(false)
  })

  it('没有基础柱的事件保留null收盘状态，叠加蜡烛使用自身的真实收盘时间', () => {
    const input = frame([candle(0)], { now: minute })
    const raw = result({ markers: [{ id: 'm', openTime: 10 * minute, value: 4, confirmedAt: minute, labelKey: 'buy', direction: 'up', colorIndex: 0 }],
      candles: [{ candle: { ...candle(0), closeTime: 60 * minute - 1 }, confirmedAt: minute }] })
    const value = projectIndicatorQueryResult(raw, volume, input, 10, false)
    expect(value.data.markers.items[0]).toMatchObject({ confirmed: true, candleClosed: null })
    expect(value.data.candles.items[0]).toMatchObject({ confirmed: true, candleClosed: false })
  })

  it.each([
    ['loading', 'loading', 'source-pending'], ['stale', 'error', 'source-error'],
    ['error', 'error', 'source-error'], ['disabled', 'unavailable', 'unsupported-product'],
  ] as const)('基础来源%s状态覆盖ready并保留实际数值', (sourceStatus, status, reason) => {
    const input = frame([candle(0)])
    const raw = fullResult()
    const value = projectIndicatorQueryResult(raw, volume, { ...input,
      market: { ...input.market, source: { ...input.market.source, status: sourceStatus, error: '真实来源诊断' } } }, 10, false)
    expect(value).toMatchObject({ status, reason })
    expect(value.data.series[0]!.points.total).toBe(3)
  })

  it('未预热或缺少辅助数据保持空集合及null，不制造数值或历史信号', () => {
    const raw = result({ status: 'unavailable', reason: 'source-error', unit: null, anchorTime: null })
    const value = projectIndicatorQueryResult(raw, volume, frame([]), 10, true)
    expect(value).toMatchObject({ status: 'unavailable', reason: 'source-error', unit: null, anchorTime: null, truncated: false,
      data: { series: [], heatmap: null, profile: null, structure: [], markers: { items: [], total: 0, truncated: false } } })
  })

  it('完整查询满足封闭schema，额外嵌套字段与缺失固定字段均拒绝', () => {
    const input = frame([candle(0), candle(1), candle(2)])
    const bundle: IndicatorQueryBundle = { symbol: 'BTCUSDT', product: 'usdm', interval: '1m', observedAt: input.now,
      sourceStatus: 'ready', sourceError: null, historyStart: null, inputCandles: 3, closedOnly: false,
      indicators: [projectIndicatorQueryResult(fullResult(), volume, input, 2, false)] }
    const schema = valueSchemaSpecToJsonSchema(INDICATOR_QUERY_SCHEMA)
    expect(validateJsonSchemaValue(schema, bundle)).toEqual([])
    expect(validateJsonSchemaValue(schema, { ...bundle, extra: 1 }).length).toBeGreaterThan(0)
    const extra = structuredClone(bundle)
    Object.assign(extra.indicators[0]!.data.profile!.levels.items[0]!, { extra: 1 })
    expect(validateJsonSchemaValue(schema, extra).length).toBeGreaterThan(0)
    const { sourceError: omitted, ...missing } = bundle
    expect(omitted).toBeNull()
    expect(validateJsonSchemaValue(schema, missing).length).toBeGreaterThan(0)
    const emptyBundle = { ...bundle, indicators: [projectIndicatorQueryResult(result(), volume, input, 2, true)] }
    expect(validateJsonSchemaValue(schema, emptyBundle)).toEqual([])
  })
})
