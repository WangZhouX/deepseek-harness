/** 指标数值、可知时刻和滚动状态的独立回归。 */
import { describe, expect, it } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../src/indicators/engine.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorResult, IndicatorSeriesKey } from '../src/indicators/types.ts'

const minute = 60_000
const config = { maxCandles: 50, warmupCandles: 20, maxRegions: 3 }
function candle(index: number, close = index + 10, fields: Partial<MarketCandle> = {}): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: close - 1, high: close + 2, low: close - 2, close,
    volume: { value: 2, kind: 'base-asset', unit: 'BTC' }, quoteVolume: { value: close * 2, kind: 'quote-asset', unit: 'USDT' }, baseVolume: null, ...fields }
}
function frame(candles: readonly MarketCandle[], fields: Partial<IndicatorFrame> = {}): IndicatorFrame {
  const contract: MarketCandles['contract'] = { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { market: { product: 'usdm', symbol: 'BTCUSDT', interval: '1m', contract,
    source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null }, candles, updatedAt: 1 },
  history: [], historyStatus: 'ready', historyError: null, sources: [], now: 100_000_000, generation: 1, ...fields }
}
function instance(kind: 'ema' | 'atr' | 'rsi', period: number): IndicatorInstance {
  const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
  if (kind === 'ema') return { ...style, kind, parameters: { period1: period, period2: period + 1 } }
  return { ...style, kind, parameters: { period } }
}
function values(result: IndicatorResult | undefined, key: IndicatorSeriesKey): number[] {
  return result?.series.find(series => series.key === key)?.points.map(point => point.value) ?? []
}
const style = { visible: true, colors: ['#fff'], lineWidth: 1 as const }
const obv: IndicatorInstance = { ...style, kind: 'obv', parameters: {} }
const vwap: IndicatorInstance = { ...style, kind: 'vwap', parameters: {} }
const fvg: IndicatorInstance = { ...style, kind: 'fvg', parameters: {} }
const volume: IndicatorInstance = { ...style, kind: 'volume', parameters: {} }
const indicators: readonly IndicatorInstance[] = [volume, { ...style, kind: 'ma', parameters: { period1: 2, period2: 3, period3: 4 } },
  instance('ema', 3), { ...style, kind: 'boll', parameters: { period: 3, multiplier: 2 } },
  { ...style, kind: 'macd', parameters: { fast: 2, slow: 3, signal: 2 } }, { ...style, kind: 'kdj', parameters: { period: 3, k: 3, d: 3 } },
  instance('rsi', 3), instance('atr', 3), obv, vwap, fvg,
  { ...style, kind: 'supertrend', parameters: { period: 3, multiplier: 1 } },
  { ...style, kind: 'chandelier', parameters: { period: 3, multiplier: 1 } }]

describe('纯指标引擎', () => {
  it('使用独立EMA种子和额外历史，只对可视开盘时间发布', () => {
    const engine = createIndicatorEngine(config)
    const input = frame([candle(3, 8), candle(4, 4)], { history: [candle(0, 1), candle(1, 2), candle(2, 3)] })
    const result = engine.calculate(input, [instance('ema', 3)])[0]
    expect(result).toMatchObject({ algorithmVersion: 1, status: 'ready', kind: 'ema', placement: 'overlay' })
    expect(values(result, 'ema1')).toEqual([5, 4.5])
    expect(result?.series[0]?.points.map(point => point.openTime)).toEqual([3 * minute, 4 * minute])
  })

  it('初次历史加载期间不发会重新设种子的递推值，失败明确标记', () => {
    const engine = createIndicatorEngine(config)
    const input = frame([candle(0), candle(1), candle(2)], { historyStatus: 'loading' })
    expect(engine.calculate(input, [instance('ema', 2)])[0]).toMatchObject({ status: 'loading', reason: 'source-pending', series: [] })
    expect(engine.calculate({ ...input, historyStatus: 'error', historyError: '预热失败' }, [instance('ema', 2)])[0]).toMatchObject({ status: 'error', reason: 'source-error' })
  })

  it('最新同根多次更新均从前一确定状态计算，确认时刻等于closeTime加一', () => {
    const engine = createIndicatorEngine(config)
    const initial = [candle(0, 1), candle(1, 2), candle(2, 3)]
    engine.calculate(frame(initial, { now: 2 * minute }), [instance('ema', 2)])
    const changed = [initial[0]!, initial[1]!, candle(2, 9)]
    const first = engine.calculate(frame(changed, { now: 3 * minute - 1 }), [instance('ema', 2)])[0]
    const second = engine.calculate(frame(changed, { now: 3 * minute }), [instance('ema', 2)])[0]
    expect(values(first, 'ema1')).toEqual([1.5, 6.5])
    expect(values(second, 'ema1')).toEqual(values(first, 'ema1'))
    expect(first?.series[0]?.points.at(-1)?.confirmedAt).toBe(3 * minute)
  })

  it('滚动裁剪保持EMA和Wilder状态，与无限参考序列一致', () => {
    const small = createIndicatorEngine({ ...config, maxCandles: 4 })
    const all = Array.from({ length: 80 }, (_, index) => candle(index, 20 + Math.sin(index) * 5))
    const indicators = [instance('ema', 3), instance('atr', 3), instance('rsi', 3)]
    for (let index = 4; index <= all.length; index++) {
      const actual = small.calculate(frame(all.slice(index - 4, index)), indicators)
      const expected = createIndicatorEngine(config).calculate(frame(all.slice(0, index)), indicators)
      expect(values(actual[0], 'ema1').at(-1)).toBeCloseTo(values(expected[0], 'ema1').at(-1)!, 12)
      expect(values(actual[1], 'atr').at(-1)).toBeCloseTo(values(expected[1], 'atr').at(-1)!, 12)
      expect(values(actual[2], 'rsi').at(-1)).toBeCloseTo(values(expected[2], 'rsi').at(-1)!, 12)
    }
  })

  it('历史前插重新预热EMA，代次变化清空旧合约状态', () => {
    const engine = createIndicatorEngine(config)
    const indicators = [instance('ema', 3)]
    engine.calculate(frame([candle(3, 8), candle(4, 4), candle(5, 10)]), indicators)
    expect(values(engine.calculate(frame([candle(3, 8), candle(4, 4), candle(5, 10)], { history: [candle(0, 1), candle(1, 2), candle(2, 3)] }), indicators)[0], 'ema1')).toEqual([5, 4.5, 7.25])
    expect(values(engine.calculate(frame([candle(100, 40)], { generation: 2 }), indicators)[0], 'ema1')).toEqual([])
    engine.dispose()
    engine.dispose()
    expect(engine.calculate(frame([candle(0)]), indicators)).toEqual([])
  })

  it('全部本地公式保留固定键、颜色索引、量单位和显式方向', () => {
    const candles = Array.from({ length: 12 }, (_, index) => candle(index, index < 6 ? index + 10 : 20 - index))
    const result = createIndicatorEngine(config).calculate(frame(candles), indicators)
    expect(result).toHaveLength(13)
    expect(result.every(item => item.status === 'ready')).toBe(true)
    expect(result[0]).toMatchObject({ unit: 'BTC', placement: 'pane', anchorTime: null })
    expect(result[3]?.series.map(item => [item.key, item.colorIndex])).toEqual([['upper', 0], ['middle', 1], ['lower', 2]])
    expect(result[4]?.series[2]).toMatchObject({ key: 'histogram', colorIndex: 2, negativeColorIndex: 3 })
    expect(result[11]?.directions.map(item => item.value)).toContain('up')
    expect(result[11]?.directions.map(item => item.value)).toContain('down')
    expect(result[11]?.series[0]?.points.map(point => point.colorIndex)).toContain(1)
    expect(result[12]?.directions.length).toBeGreaterThan(0)
    expect(result[5]?.unit).toBeNull()
    expect(result[6]?.unit).toBeNull()
    expect(result[10]?.unit).toBeNull()
  })

  it('OBV历史前插逆推，滚动裁剪和纯样式变化不移动计算锚点', () => {
    const engine = createIndicatorEngine({ ...config, maxCandles: 3 })
    const first = [candle(3, 10), candle(4, 14), candle(5, 12)]
    const baseline = engine.calculate(frame(first), [obv])[0]
    expect(values(baseline, 'obv')).toEqual([0, 2, 0])
    expect(baseline?.anchorTime).toBe(3 * minute)
    const full = [candle(0, 5), candle(1, 6), candle(2, 7), ...first]
    const inserted = engine.calculate(frame(full), [{ ...obv, colors: ['#123456'], visible: false }])[0]
    expect(values(inserted, 'obv')).toEqual([-6, -4, -2, 0, 2, 0])
    expect(inserted?.anchorTime).toBe(baseline?.anchorTime)
    const rolled = engine.calculate(frame([candle(4, 14), candle(5, 12), candle(6, 16)]), [obv])[0]
    expect(values(rolled, 'obv')).toEqual([2, 0, 2])
    expect(rolled?.anchorTime).toBe(3 * minute)
    engine.calculate(frame([]), [])
    expect(engine.calculate(frame([candle(6, 16)]), [obv])[0]?.anchorTime).toBe(6 * minute)
  })

  it('VWAP保持滚动前累计，重复旧预热数据不会重设日内前缀', () => {
    const engine = createIndicatorEngine({ ...config, maxCandles: 2 })
    const all = Array.from({ length: 10 }, (_, index) => candle(index, index + 1))
    for (let index = 2; index <= all.length; index++) {
      const actual = engine.calculate(frame(all.slice(index - 2, index), { history: all.slice(0, 2) }), [vwap])[0]
      expect(values(actual, 'vwap').at(-1)).toBe((index + 1) / 2)
      expect(actual?.anchorTime).toBe(0)
    }
  })

  it('OBV锚点已裁剪且历史前缀断开时，只保留有可信前置状态的后缀', () => {
    const engine = createIndicatorEngine({ ...config, maxCandles: 3 })
    engine.calculate(frame([candle(3, 10), candle(4, 14), candle(5, 12)]), [obv])
    engine.calculate(frame([candle(4, 14), candle(5, 12), candle(6, 16)]), [obv])
    engine.calculate(frame([candle(5, 12), candle(6, 16), candle(7, 18)]), [obv])
    const discontinuous = [candle(0, 5), candle(1, 6), candle(2, 7), candle(5, 12), candle(6, 16), candle(7, 18)]
    const result = engine.calculate(frame(discontinuous), [obv])[0]
    expect(result?.series[0]?.points.map(point => point.openTime)).toEqual([5 * minute, 6 * minute, 7 * minute])
    expect(values(result, 'obv')).toEqual([0, 2, 4])
    expect(result?.anchorTime).toBe(3 * minute)
  })

  it('VWAP没有UTC日锚点、零累计量和不支持产品周期分别保留原因', () => {
    expect(createIndicatorEngine(config).calculate(frame([candle(1)]), [vwap])[0]).toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
    const zero = candle(0, 10, { volume: { value: 0, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 0, unit: 'USDT', kind: 'quote-asset' } })
    expect(createIndicatorEngine(config).calculate(frame([zero]), [vwap])[0]).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    const input = frame([candle(0)])
    expect(createIndicatorEngine(config).calculate({ ...input, market: { ...input.market, product: 'coinm' } }, [vwap])[0])
      .toMatchObject({ status: 'unavailable', reason: 'unsupported-product' })
    for (const interval of ['3d', '1w', '1M'] as const) {
      expect(createIndicatorEngine(config).calculate({ ...input, market: { ...input.market, interval } }, [vwap])[0])
        .toMatchObject({ status: 'unavailable', reason: 'unsupported-interval' })
    }
  })

  it('空行情不创建OBV锚点，后续首根形成新锚点；参数变化重新预热', () => {
    const engine = createIndicatorEngine(config)
    expect(engine.calculate(frame([]), [volume, obv, vwap]).map(item => [item.status, item.anchorTime])).toEqual([
      ['warming', null], ['warming', null], ['warming', null],
    ])
    expect(engine.calculate(frame([candle(0)]), [obv])[0]).toMatchObject({ status: 'ready', anchorTime: 0 })
    const first = frame([candle(0, 1), candle(1, 2), candle(2, 3)])
    engine.calculate(first, [instance('ema', 2)])
    expect(values(engine.calculate(first, [instance('ema', 4)])[0], 'ema1')).toEqual([])
    const historyLoading = frame(first.market.candles, { historyStatus: 'loading' })
    expect(engine.calculate(historyLoading, [instance('ema', 4)])[0]?.status).toBe('warming')
    expect(createIndicatorEngine(config).calculate(historyLoading, [volume])[0]?.status).toBe('ready')
  })

  it('真实高周期来源走统一计算入口，错误来源不会伪造输出', () => {
    const higher: IndicatorInstance = { ...style, kind: 'higher-candles', parameters: { period: '1d' } }
    expect(createIndicatorEngine(config).calculate(frame([candle(0)]), [higher])[0])
      .toMatchObject({ status: 'loading', reason: 'source-pending', candles: [] })
  })

  it('已有递推值在历史补载失败时保留数值并报告来源错误', () => {
    const engine = createIndicatorEngine(config)
    const input = frame([candle(0, 1), candle(1, 2), candle(2, 3)])
    const baseline = engine.calculate(input, [instance('ema', 2)])[0]
    const failed = engine.calculate({ ...input, historyStatus: 'error', historyError: '历史请求失败' }, [instance('ema', 2)])[0]
    expect(failed).toMatchObject({ status: 'error', reason: 'source-error' })
    expect(values(failed, 'ema1')).toEqual(values(baseline, 'ema1'))
  })

  it('空输入和改参数都不构成可信种子，初次历史加载时继续等待', () => {
    const engine = createIndicatorEngine(config)
    engine.calculate(frame([]), [instance('ema', 2)])
    const input = frame([candle(0, 1), candle(1, 2), candle(2, 3)], { historyStatus: 'loading' })
    expect(engine.calculate(input, [instance('ema', 2)])[0]).toMatchObject({ status: 'loading', series: [] })
    engine.calculate({ ...input, historyStatus: 'ready' }, [instance('ema', 2)])
    expect(engine.calculate(input, [instance('ema', 3)])[0]).toMatchObject({ status: 'loading', series: [] })
  })

  it('FVG确认时刻和回填在滚动裁剪后保留，未收盘第三柱反复更新不会提前形成', () => {
    const engine = createIndicatorEngine({ ...config, maxCandles: 2 })
    const candles = [candle(0, 2, { low: 1, high: 2 }), candle(1, 3, { low: 2, high: 3 }), candle(2, 5, { low: 4, high: 5 })]
    expect(engine.calculate(frame(candles, { now: 3 * minute - 1 }), [fvg])[0]?.regions).toEqual([])
    expect(engine.calculate(frame(candles, { now: 3 * minute }), [fvg])[0]?.regions[0]).toMatchObject({ status: 'open', confirmedAt: 3 * minute })
    const touching = candle(3, 5, { low: 3, high: 5 })
    expect(engine.calculate(frame([candles[2]!, touching]), [fvg])[0]?.regions[0]?.status).toBe('touched')
    const filling = candle(4, 4, { low: 1, high: 5 })
    expect(engine.calculate(frame([touching, filling]), [fvg])[0]?.regions[0]).toMatchObject({ status: 'filled', to: 5 * minute })
    expect(engine.calculate(frame([touching, { ...filling, low: 4 }]), [fvg])[0]?.regions[0]?.status).toBe('touched')
  })

  it('极端有限输入产生的非有限计算值留白', () => {
    const huge: IndicatorInstance = { ...style, kind: 'ma', parameters: { period1: 2, period2: 2, period3: 2 } }
    const result = createIndicatorEngine(config).calculate(frame([candle(0, Number.MAX_VALUE), candle(1, Number.MAX_VALUE)]), [huge])[0]
    expect(values(result, 'ma1')).toEqual([])
    expect(result?.status).toBe('warming')
  })

  it('滚动后回退一根可视柱时，复用裁剪边界的可信样本', () => {
    const engine = createIndicatorEngine({ ...config, maxCandles: 3 })
    const all = [candle(3, 10), candle(4, 14), candle(5, 12), candle(6, 16), candle(7, 18)]
    const instances = [instance('ema', 2), obv]
    engine.calculate(frame(all.slice(0, 3)), instances)
    engine.calculate(frame(all.slice(1, 4)), instances)
    engine.calculate(frame(all.slice(2)), instances)
    const actual = engine.calculate(frame(all.slice(1, 4)), instances)
    const expected = createIndicatorEngine(config).calculate(frame(all.slice(0, 4)), instances)
    expect(values(actual[0], 'ema1')).toEqual(values(expected[0], 'ema1'))
    expect(values(actual[1], 'obv')).toEqual([2, 0, 2])
    expect(actual[1]?.anchorTime).toBe(3 * minute)
    const replay = engine.calculate(frame(all.slice(0, 4)), instances)
    expect(values(replay[1], 'obv')).toEqual([0, 2, 0, 2])
    expect(replay[1]?.anchorTime).toBe(3 * minute)
  })

  it('回到原计算起点的完整历史可重新播放；不含起点的未知旧段明确预热不足', () => {
    const all = Array.from({ length: 8 }, (_, index) => candle(index, index + 1))
    const engine = createIndicatorEngine({ ...config, maxCandles: 3 })
    for (let index = 3; index <= all.length; index++) engine.calculate(frame(all.slice(index - 3, index)), [instance('ema', 2)])
    const partial = engine.calculate(frame(all.slice(2, 6)), [instance('ema', 2)])[0]
    expect(partial).toMatchObject({ status: 'warming', reason: 'not-enough-data' })
    expect(partial?.series[0]?.points.map(point => point.openTime)).toEqual([4 * minute, 5 * minute])
    const replay = engine.calculate(frame(all.slice(0, 6)), [instance('ema', 2)])[0]
    expect(values(replay, 'ema1')).toEqual(values(createIndicatorEngine(config).calculate(frame(all.slice(0, 6)), [instance('ema', 2)])[0], 'ema1'))
    expect(replay?.status).toBe('ready')
  })

  it('旧日VWAP有效而新日缺锚点时，保留旧值和当日锚点不足原因', () => {
    const result = createIndicatorEngine(config).calculate(frame([candle(0), candle(1), candle(1441)]), [vwap])[0]
    expect(values(result, 'vwap')).toEqual([10, 10.5])
    expect(result).toMatchObject({ status: 'warming', reason: 'anchor-incomplete' })
  })

  it('OBV回退多根旧柱时，从可信检查点逆推，保持原锚点和已知后缀', () => {
    const all = Array.from({ length: 8 }, (_, index) => candle(index, index + 1))
    const engine = createIndicatorEngine({ ...config, maxCandles: 3 })
    for (let index = 3; index <= all.length; index++) engine.calculate(frame(all.slice(index - 3, index)), [obv])
    const result = engine.calculate(frame(all.slice(2, 6)), [obv])[0]
    expect(result).toMatchObject({ status: 'ready', anchorTime: 0 })
    expect(values(result, 'obv')).toEqual([4, 6, 8, 10])
  })

  it('一目先行线从预热形成柱位移到真实可视柱，迟行线保留后来确认时刻', () => {
    const ichimoku: IndicatorInstance = { ...style, kind: 'ichimoku',
      parameters: { conversion: 2, base: 3, span: 4, displacement: 2 } }
    const all = Array.from({ length: 8 }, (_, index) => candle(index))
    const result = createIndicatorEngine(config).calculate(frame(all.slice(4), { history: all.slice(0, 4) }), [ichimoku])[0]
    expect(values(result, 'senkouA')).toEqual([11.25, 12.25, 13.25, 14.25])
    expect(result?.series.find(series => series.key === 'senkouA')?.points[0]).toMatchObject({ openTime: 4 * minute, confirmedAt: 3 * minute })
    expect(values(result, 'senkouB')).toEqual([11.5, 12.5, 13.5])
    expect(result?.series.find(series => series.key === 'chikou')?.points[0]).toMatchObject({ openTime: 4 * minute, value: 16, confirmedAt: 7 * minute })
    expect(result?.regions[0]).toEqual({ from: 5 * minute, to: 6 * minute, lower: 11.5, upper: 12.25,
      direction: 'up', confirmedAt: 4 * minute, status: 'open' })
    expect(result?.regions).toHaveLength(3)
  })

  it('一目位移不跨缺失基础柱，也不推测不存在的未来轴点', () => {
    const ichimoku: IndicatorInstance = { ...style, kind: 'ichimoku',
      parameters: { conversion: 2, base: 3, span: 4, displacement: 2 } }
    const all = [0, 1, 2, 3, 5, 6, 7].map(index => candle(index))
    const result = createIndicatorEngine(config).calculate(frame(all), [ichimoku])[0]
    expect(result?.series.find(series => series.key === 'senkouA')?.points.map(point => point.openTime)).toEqual([7 * minute])
    expect(result?.series.find(series => series.key === 'chikou')?.points.map(point => point.openTime)).toEqual([0, minute, 5 * minute])
  })

  it('一目满窗滚动仍保留位移前的有界原始样本，云和曲线与完整历史一致', () => {
    const ichimoku: IndicatorInstance = { ...style, kind: 'ichimoku',
      parameters: { conversion: 2, base: 3, span: 4, displacement: 3 } }
    const all = Array.from({ length: 24 }, (_, index) => candle(index, 10 + Math.sin(index) * 3))
    const engine = createIndicatorEngine({ ...config, maxCandles: 8 })
    for (let index = 8; index <= all.length; index++) {
      const visible = all.slice(index - 8, index)
      const actual = engine.calculate(frame(visible), [ichimoku])[0]
      const expected = createIndicatorEngine(config).calculate(frame(visible, { history: all.slice(0, index - 8) }), [ichimoku])[0]
      expect(actual?.series).toEqual(expected?.series)
      expect(actual?.regions).toEqual(expected?.regions)
    }
    const visible = all.slice(-9, -1)
    const retreated = engine.calculate(frame(visible), [ichimoku])[0]
    const reference = createIndicatorEngine(config).calculate(frame(visible, { history: all.slice(0, 15) }), [ichimoku])[0]
    expect(retreated?.series).toEqual(reference?.series)
    expect(retreated?.regions).toEqual(reference?.regions)
  })

  it('一目无形成样本时没有虚构轨道或云区间', () => {
    const ichimoku: IndicatorInstance = { ...style, kind: 'ichimoku',
      parameters: { conversion: 2, base: 3, span: 4, displacement: 2 } }
    const result = createIndicatorEngine(config).calculate(frame([]), [ichimoku])[0]
    expect(result).toMatchObject({ status: 'warming', regions: [] })
    expect(result?.series.every(series => series.points.length === 0)).toBe(true)
  })

  it('一目完整云轴使用基础K线预算，FVG区域上限不截断云的前段', () => {
    const ichimoku: IndicatorInstance = { ...style, kind: 'ichimoku',
      parameters: { conversion: 2, base: 3, span: 4, displacement: 2 } }
    const all = Array.from({ length: 110 }, (_, index) => candle(index))
    const result = createIndicatorEngine({ ...config, maxCandles: 200, maxRegions: 1 }).calculate(frame(all), [ichimoku])[0]
    expect(result?.regions).toHaveLength(105)
    expect(result?.regions[0]?.from).toBe(5 * minute)
    expect(result?.regions.at(-1)?.to).toBe(110 * minute)
  })

  it('高周期成熟种子不因前插重设，来源代次变化只重建所属源上下文', () => {
    const hour = 60 * minute
    const closes = [10, 30, 6, 18, 25, 4, 9, 1, 13, 7, 20, 6]
    const source = closes.map((value, index) => candle(index * 60, value, { closeTime: (index + 1) * hour - 1 }))
    const mtf: IndicatorInstance = { ...style, kind: 'mtf-macd', parameters: { timeframe: '1h', fast: 2, slow: 3, signal: 2 } }
    const trend: IndicatorInstance = { ...style, kind: 'mtf-supertrend', parameters: { timeframe: '1h', period: 2, multiplier: 1 } }
    const base = [candle(12 * 60, 10), candle(12 * 60 + 1, 12), candle(12 * 60 + 2, 9)]
    const input = frame(base, { now: 13 * hour, sources: [{ interval: '1h', status: 'ready', error: null, candles: source.slice(5) }] })
    const engine = createIndicatorEngine(config)
    const baseline = engine.calculate(input, [mtf, trend, instance('ema', 2)])
    const prefixed = { ...input, sources: [{ interval: '1h' as const, status: 'ready' as const, error: null, candles: source }] }
    const stable = engine.calculate(prefixed, [mtf, trend, instance('ema', 2)])
    expect(stable.map(item => item.series)).toEqual(baseline.map(item => item.series))
    const reset = engine.calculate({ ...prefixed, sources: [{ ...prefixed.sources[0]!, generation: 1 }] }, [mtf, trend, instance('ema', 2)])
    const fresh = createIndicatorEngine(config).calculate(prefixed, [mtf, trend])
    expect(reset.slice(0, 2).map(item => item.series)).toEqual(fresh.map(item => item.series))
    expect(reset[2]?.series).toEqual(baseline[2]?.series)
    expect(engine.calculate({ ...prefixed, generation: 2 }, [mtf])[0]?.series).toEqual(fresh[0]?.series)
  })

  it('高周期滚动裁剪和参数切换分别使用独立的可信检查点', () => {
    const hour = 60 * minute
    const source = Array.from({ length: 24 }, (_, index) => candle(index * 60, 10 + Math.sin(index) * 3,
      { closeTime: (index + 1) * hour - 1 }))
    const mtf: IndicatorInstance = { ...style, kind: 'mtf-macd', parameters: { timeframe: '1h', fast: 2, slow: 3, signal: 2 } }
    const engine = createIndicatorEngine({ ...config, maxCandles: 4 })
    for (let count = 4; count <= source.length; count++) {
      const input = frame([candle(count * 60)], { now: (count + 1) * hour,
        sources: [{ interval: '1h', status: 'ready', error: null, candles: source.slice(count - 4, count), generation: 1 }] })
      const actual = engine.calculate(input, [mtf])[0]
      const expected = createIndicatorEngine(config).calculate({ ...input,
        sources: [{ ...input.sources[0]!, candles: source.slice(0, count) }] }, [mtf])[0]
      expect(actual?.series).toEqual(expected?.series)
    }
    const full = frame([candle(24 * 60)], { now: 25 * hour,
      sources: [{ interval: '1h', status: 'ready', error: null, candles: source }] })
    const changed: IndicatorInstance = { ...mtf, parameters: { timeframe: '1h', fast: 1, slow: 4, signal: 1 } }
    expect(engine.calculate(full, [changed])[0]?.series).toEqual(createIndicatorEngine(config).calculate(full, [changed])[0]?.series)
    engine.calculate(full, [])
    expect(engine.calculate(full, [changed])[0]?.series).toEqual(createIndicatorEngine(config).calculate(full, [changed])[0]?.series)
  })

  it('新有限窗口可在补载时出完整窗口，递推指标继续等待；输出单位明确', () => {
    const all = Array.from({ length: 40 }, (_, index) => candle(index))
    const inputs: readonly IndicatorInstance[] = [
      { ...style, kind: 'cci', parameters: { period: 3 } }, { ...style, kind: 'ao', parameters: { fast: 2, slow: 3 } },
      { ...style, kind: 'gmma', parameters: {} }, { ...style, kind: 'sar', parameters: { start: 0.02, step: 0.02, maximum: 0.2 } },
      { ...style, kind: 'squeeze', parameters: { period: 3, multiplier: 2, kcPeriod: 3, kcMultiplier: 1.5 } },
    ]
    const results = createIndicatorEngine(config).calculate(frame(all, { historyStatus: 'loading' }), inputs)
    expect(results.map(item => item.status)).toEqual(['ready', 'ready', 'loading', 'loading', 'ready'])
    expect(results.map(item => item.unit)).toEqual([null, 'USDT', 'USDT', 'USDT', 'USDT'])
    expect(results[1]?.placement).toBe('pane')
    expect(results[3]?.placement).toBe('overlay')
    expect(results[4]?.series.find(item => item.key === 'squeeze-state')?.type).toBe('points')
  })
})
