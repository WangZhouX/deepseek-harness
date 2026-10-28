// @vitest-environment jsdom
/** 浏览器存储是输入边界，损坏数据回退并保留可继续操作的设置。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIndicatorInstance, indicatorDefinitions } from '../src/web/indicator-catalog.ts'
import { defaultIndicatorPreferences, loadIndicatorPreferences, saveIndicatorPreferences, validateIndicatorPreferences } from '../src/web/indicator-preferences.ts'
import { indicatorText } from '../src/web/locales/indicators.ts'

const key = 'dsh-market-indicators-v1'
type Wire = { version: unknown; indicators: Record<string, unknown>[]; favorites: unknown[]; chart: Record<string, unknown> }
const wire = (): Wire => JSON.parse(JSON.stringify(defaultIndicatorPreferences())) as Wire
const instance = (kind = 'ma'): Record<string, unknown> => {
  const definition = indicatorDefinitions.find(item => item.kind === kind)!
  return JSON.parse(JSON.stringify(createIndicatorInstance(definition.kind!))) as Record<string, unknown>
}
beforeEach(() => { localStorage.clear() })
afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('指标偏好输入校验', () => {
  it('默认启用成交量、BOLL、MACD、KDJ，本地时间双网格，并返回相互独立的设置', () => {
    const first = defaultIndicatorPreferences()
    const second = defaultIndicatorPreferences()
    expect(first.version).toBe(1)
    expect(first.indicators.map(item => item.kind)).toEqual(['volume', 'boll', 'macd', 'kdj'])
    expect(first.chart.timezone).toBe('local')
    expect(first.chart.showVerticalGrid).toBe(true)
    expect(first.chart.showHorizontalGrid).toBe(true)
    expect(first.favorites).toEqual([])
    expect(first).toEqual(second)
    expect(first.chart).not.toBe(second.chart)
    expect(first.indicators[0]?.colors).not.toBe(second.indicators[0]?.colors)
    expect(validateIndicatorPreferences(first)).toEqual(first)
  })

  it('保存过的UTC设置保持UTC，不随新的本地时间默认值改变', () => {
    const saved = { ...defaultIndicatorPreferences(), chart: { ...defaultIndicatorPreferences().chart, timezone: 'utc' as const } }
    expect(saveIndicatorPreferences(localStorage, saved)).toBe(true)
    expect(loadIndicatorPreferences(localStorage)).toEqual({ preferences: saved, storageError: null })
    expect(validateIndicatorPreferences(saved).chart.timezone).toBe('utc')
  })

  it('全部75种指标和暂不可用项目收藏均可保存，读取所得对象不共享输入', () => {
    const value = wire()
    value.indicators = indicatorDefinitions.filter(item => item.kind !== null).map(item => instance(item.kind!))
    value.favorites = ['smc', 'volume', 'hyperliquid-whales']
    const parsed = validateIndicatorPreferences(value)
    expect(parsed.indicators).toHaveLength(75)
    expect(parsed.favorites).toEqual(value.favorites)
    expect(parsed.indicators).not.toBe(value.indicators)
    expect(parsed.indicators[0]?.parameters).not.toBe(value.indicators[0]?.parameters)
    expect(parsed.indicators[0]?.colors).not.toBe(value.indicators[0]?.colors)
    expect(parsed.chart).not.toBe(value.chart)
    expect(parsed.favorites).not.toBe(value.favorites)
    expect(saveIndicatorPreferences(localStorage, parsed)).toBe(true)
    expect(loadIndicatorPreferences(localStorage)).toEqual({ preferences: parsed, storageError: null })
  })

  it('SAR、QQE及流量指标保存小数，旧版偏好仍可读取', () => {
    const old = defaultIndicatorPreferences()
    localStorage.setItem(key, JSON.stringify(old))
    expect(loadIndicatorPreferences(localStorage)).toEqual({ preferences: old, storageError: null })
    const value = wire()
    value.indicators = [
      { kind: 'sar', parameters: { start: 0.015, step: 0.005, maximum: 0.25 }, visible: true, colors: ['#123456'], lineWidth: 2 },
      { kind: 'qqe', parameters: { period: 14, smoothing: 5, multiplier: 4.236 }, visible: true, colors: ['#123456', '#654321'], lineWidth: 2 },
      { kind: 'vfi', parameters: { period: 130, coefficient: 0, volumeMultiplier: 2.5, signal: 5 }, visible: true, colors: ['#123456', '#654321', '#888888'], lineWidth: 2 },
    ]
    const parsed = validateIndicatorPreferences(value)
    expect(parsed.indicators.map(item => item.parameters)).toEqual(value.indicators.map(item => item.parameters))
    expect(saveIndicatorPreferences(localStorage, parsed)).toBe(true)
    expect(loadIndicatorPreferences(localStorage).preferences).toEqual(parsed)
  })

  it('新增小数参数接受两个端点，高周期设置保留明确来源', () => {
    const cases: readonly [string, string, readonly number[]][] = [
      ['sar', 'start', [0.001, 1]], ['sar', 'step', [0.001, 1]], ['sar', 'maximum', [0.001, 1]],
      ['vfi', 'coefficient', [0, 5]], ['vfi', 'volumeMultiplier', [0.1, 20]],
      ['vix-fix', 'percentile', [0.01, 1]], ['nw-envelope', 'bandwidth', [0.1, 200]],
      ['squeeze', 'kcMultiplier', [0.1, 20]],
    ]
    for (const [kind, parameter, endpoints] of cases) for (const endpoint of endpoints) {
      const value = wire()
      const indicator = instance(kind)
      const parameters = indicator.parameters as Record<string, unknown>
      if (kind === 'sar') Object.assign(parameters, { start: 0.001, step: 0.001, maximum: 1 })
      parameters[parameter] = endpoint
      value.indicators = [indicator]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual(parameters)
    }
    for (const timeframe of ['1h', '4h', '1d', '1w', '1M']) for (const kind of ['mtf-macd', 'mtf-supertrend']) {
      const value = wire()
      const indicator = instance(kind)
      Object.assign(indicator.parameters as object, { timeframe })
      value.indicators = [indicator]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual(indicator.parameters)
    }
    const equalIchimoku = wire()
    equalIchimoku.indicators = [{ ...instance('ichimoku'), parameters: { conversion: 20, base: 20, span: 20, displacement: 1 } }]
    expect(validateIndicatorPreferences(equalIchimoku).indicators[0]?.parameters).toEqual(equalIchimoku.indicators[0]!.parameters)
  })

  it.each([
    ['BBI第一第二周期相同', 'bbi', { period1: 6, period2: 6, period3: 12, period4: 24 }],
    ['BBI第二第三周期相同', 'bbi', { period1: 3, period2: 12, period3: 12, period4: 24 }],
    ['BBI第三第四周期逆序', 'bbi', { period1: 3, period2: 6, period3: 24, period4: 12 }],
    ['一目转换线大于基准线', 'ichimoku', { conversion: 27, base: 26, span: 52, displacement: 26 }],
    ['一目基准线大于跨度', 'ichimoku', { conversion: 9, base: 53, span: 52, displacement: 26 }],
    ['AO快周期不小于慢周期', 'ao', { fast: 34, slow: 34 }],
    ['SMI快慢周期逆序', 'smi-ergodic', { fast: 21, slow: 20, signal: 5 }],
    ['SAR初始加速超过最大值', 'sar', { start: 0.3, step: 0.02, maximum: 0.2 }],
    ['SAR增量超过最大值', 'sar', { start: 0.02, step: 0.3, maximum: 0.2 }],
    ['SAR初始加速低于下限', 'sar', { start: 0.0009, step: 0.02, maximum: 0.2 }],
    ['SAR最大值超过上限', 'sar', { start: 0.02, step: 0.02, maximum: 1.001 }],
    ['VFI系数低于下限', 'vfi', { period: 130, coefficient: -0.01, volumeMultiplier: 2.5, signal: 5 }],
    ['VFI系数超过上限', 'vfi', { period: 130, coefficient: 5.001, volumeMultiplier: 2.5, signal: 5 }],
    ['Vix阈值低于下限', 'vix-fix', { period: 22, bandPeriod: 20, multiplier: 2, rangePeriod: 50, percentile: 0.009 }],
    ['Vix阈值超过上限', 'vix-fix', { period: 22, bandPeriod: 20, multiplier: 2, rangePeriod: 50, percentile: 1.001 }],
    ['核带宽低于下限', 'nw-envelope', { period: 100, bandwidth: 0.09, multiplier: 3 }],
    ['核带宽超过上限', 'nw-envelope', { period: 100, bandwidth: 200.1, multiplier: 3 }],
    ['多周期MACD快慢相同', 'mtf-macd', { timeframe: '1d', fast: 12, slow: 12, signal: 9 }],
    ['多周期MACD来源非法', 'mtf-macd', { timeframe: '2h', fast: 12, slow: 26, signal: 9 }],
    ['多周期超级趋势来源非法', 'mtf-supertrend', { timeframe: '15m', period: 10, multiplier: 3 }],
    ['枢轴点来源非法', 'pivots', { period: '4h' }],
  ])('新增参数拒绝%s', (_label, kind, parameters) => {
    const value = wire()
    value.indicators = [{ ...instance(kind), parameters }]
    expect(() => validateIndicatorPreferences(value)).toThrow(indicatorText.invalidPreferences)
  })

  it('新增特色参数在有效边界保存，开盘窗口和来源顺序保持明确', () => {
    const cases: readonly [string, Record<string, unknown>][] = [
      ['alphatrend', { period: 1, multiplier: 0.1, momentum: 'rsi' }],
      ['halftrend', { amplitude: 200, atrPeriod: 1, channelDeviation: 20 }],
      ['pivot-supertrend', { pivotPeriod: 20, atrPeriod: 200, multiplier: 0.1 }],
      ['support-resistance', { left: 1, right: 20, atrPeriod: 200, multiplier: 20 }],
      ['indicator-divergence', { left: 20, right: 1, period: 1, minSeparation: 200, maxSeparation: 200 }],
      ['cvd-divergence', { left: 1, right: 20, minSeparation: 1, maxSeparation: 200 }],
      ['patterns', { left: 1, right: 20, tolerance: 0.1, lookback: 10, dojiRatio: 0.01, shadowRatio: 1 }],
      ['patterns', { left: 20, right: 1, tolerance: 10, lookback: 200, dojiRatio: 0.5, shadowRatio: 10 }],
      ['multi-timeframe-structure', { period1: '1d', period2: '1w', period3: '1M', left: 1, right: 20 }],
      ['key-levels', { period: '1M' }],
    ]
    for (const [kind, parameters] of cases) {
      const value = wire()
      value.indicators = [{ ...instance(kind), parameters }]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual(parameters)
    }
    for (const minutes of [15, 30, 60, 120, 240]) {
      const value = wire()
      value.indicators = [{ ...instance('opening-range'), parameters: { minutes } }]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual({ minutes })
    }
  })

  it('免费来源参数保存上下界，参考合约按原始大写文本读取', () => {
    const cases: readonly [string, Record<string, unknown>][] = [
      ['swing-volume-profile', { bars: 1, bins: 4, left: 1, right: 200 }],
      ['footprint', { bars: 200, bins: 100 }],
      ['footprint-statistics', { bars: 200 }],
      ['large-orders', { threshold: 100 }], ['large-orders', { threshold: 1_000_000_000 }],
      ['tpo', { bars: 1, bins: 4, sessionMinutes: 1 }], ['tpo', { bars: 200, bins: 100, sessionMinutes: 240 }],
      ['orderbook-profile', { bins: 4, rangePercent: 0.1 }], ['liquidity-heatmap', { bins: 100, rangePercent: 50 }],
      ['large-order-net-positions', { threshold: 100.01, rangePercent: 50 }],
      ['max-pain', { expiryRank: 5 }], ['max-pain', { expiryRank: 1 }],
      ['smt-divergence', { peerSymbol: '1000_BTCUSDT', left: 200, right: 1, minSeparation: 200, maxSeparation: 200 }],
      ['smt-divergence', { peerSymbol: 'A'.repeat(80), left: 1, right: 200, minSeparation: 1, maxSeparation: 200 }],
    ]
    for (const [kind, parameters] of cases) {
      const value = wire()
      value.indicators = [{ ...instance(kind), parameters }]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual(parameters)
    }
  })

  it.each([
    ['分桶过少', 'footprint', { bars: 8, bins: 3 }],
    ['分桶超过上限', 'footprint', { bars: 8, bins: 101 }],
    ['回看柱数为零', 'footprint-statistics', { bars: 0 }],
    ['时间桶过长', 'tpo', { bars: 8, bins: 24, sessionMinutes: 241 }],
    ['金额门槛过小', 'large-orders', { threshold: 99 }],
    ['金额门槛过大', 'large-orders', { threshold: 1_000_000_001 }],
    ['盘口范围过小', 'orderbook-profile', { bins: 24, rangePercent: 0.09 }],
    ['盘口范围过大', 'liquidity-heatmap', { bins: 24, rangePercent: 50.1 }],
    ['到期顺位为零', 'max-pain', { expiryRank: 0 }],
    ['到期顺位超过上限', 'max-pain', { expiryRank: 6 }],
    ['到期顺位不是整数', 'max-pain', { expiryRank: 1.5 }],
    ['参考合约不是字符串', 'smt-divergence', { peerSymbol: 1, left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约为空', 'smt-divergence', { peerSymbol: '', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约为小写', 'smt-divergence', { peerSymbol: 'ethusdt', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约含空格', 'smt-divergence', { peerSymbol: 'ETH USDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约尾随换行', 'smt-divergence', { peerSymbol: 'ETHUSDT\n', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约尾随回车换行', 'smt-divergence', { peerSymbol: 'ETHUSDT\r\n', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约含路径', 'smt-divergence', { peerSymbol: '../ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['参考合约过长', 'smt-divergence', { peerSymbol: 'A'.repeat(81), left: 3, right: 3, minSeparation: 5, maxSeparation: 60 }],
    ['SMT间隔逆序', 'smt-divergence', { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 61, maxSeparation: 60 }],
  ])('免费来源拒绝%s', (_label, kind, parameters) => {
    const value = wire()
    value.indicators = [{ ...instance(kind), parameters }]
    expect(() => validateIndicatorPreferences(value)).toThrow(indicatorText.invalidPreferences)
  })

  it.each([
    ['未知动量分支', 'alphatrend', { period: 14, multiplier: 1, momentum: 'volume' }],
    ['缺少动量分支', 'alphatrend', { period: 14, multiplier: 1 }],
    ['左确认柱为零', 'dow', { left: 0, right: 3 }],
    ['右确认柱超过上限', 'sweep-reversal', { left: 3, right: 201 }],
    ['枢轴周期过大', 'pivot-supertrend', { pivotPeriod: 21, atrPeriod: 10, multiplier: 3 }],
    ['RSI背离间隔逆序', 'indicator-divergence', { left: 3, right: 3, period: 14, minSeparation: 61, maxSeparation: 60 }],
    ['CVD背离间隔逆序', 'cvd-divergence', { left: 3, right: 3, minSeparation: 61, maxSeparation: 60 }],
    ['CVD背离间隔过大', 'cvd-divergence', { left: 3, right: 3, minSeparation: 5, maxSeparation: 201 }],
    ['形态回看太短', 'patterns', { left: 3, right: 3, tolerance: 1, lookback: 9, dojiRatio: 0.1, shadowRatio: 2 }],
    ['形态容差太大', 'patterns', { left: 3, right: 3, tolerance: 10.1, lookback: 100, dojiRatio: 0.1, shadowRatio: 2 }],
    ['十字星比例太大', 'patterns', { left: 3, right: 3, tolerance: 1, lookback: 100, dojiRatio: 0.51, shadowRatio: 2 }],
    ['影线倍数太小', 'patterns', { left: 3, right: 3, tolerance: 1, lookback: 100, dojiRatio: 0.1, shadowRatio: 0.9 }],
    ['开盘窗口不在枚举', 'opening-range', { minutes: 45 }],
    ['开盘窗口低于下限', 'opening-range', { minutes: 0 }],
    ['关键水平来源太细', 'key-levels', { period: '4h' }],
    ['结构来源第一第二重复', 'multi-timeframe-structure', { period1: '4h', period2: '4h', period3: '1d', left: 3, right: 3 }],
    ['结构来源第二第三重复', 'multi-timeframe-structure', { period1: '1h', period2: '1d', period3: '1d', left: 3, right: 3 }],
    ['结构来源逆序', 'multi-timeframe-structure', { period1: '1d', period2: '4h', period3: '1w', left: 3, right: 3 }],
    ['结构来源非法', 'multi-timeframe-structure', { period1: '15m', period2: '4h', period3: '1d', left: 3, right: 3 }],
  ])('特色参数拒绝%s', (_label, kind, parameters) => {
    const value = wire()
    value.indicators = [{ ...instance(kind), parameters }]
    expect(() => validateIndicatorPreferences(value)).toThrow(indicatorText.invalidPreferences)
  })

  it('周期和倍数的两个边界可用，高周期来源只保留批准选项', () => {
    for (const period of [1, 200]) {
      for (const multiplier of [0.1, 20]) {
        const value = wire()
        value.indicators = [{ ...instance('boll'), parameters: { period, multiplier } }]
        expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual({ period, multiplier })
      }
    }
    for (const period of ['1d', '1w', '1M']) {
      const value = wire()
      value.indicators = [{ ...instance('previous-levels'), parameters: { period } }]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual({ period })
    }
    for (const period of ['1h', '4h', '1d', '1w', '1M']) {
      const value = wire()
      value.indicators = [{ ...instance('higher-candles'), parameters: { period } }]
      expect(validateIndicatorPreferences(value).indicators[0]?.parameters).toEqual({ period })
    }
    const styled = wire()
    styled.indicators = [{ ...instance('rsi'), colors: ['#AbC123'], lineWidth: 4, visible: false }]
    styled.chart.timezone = 'local'
    styled.chart.showHorizontalGrid = false
    expect(validateIndicatorPreferences(styled).indicators[0]?.colors).toEqual(['#AbC123'])
    for (const lineWidth of [1, 2, 3, 4]) {
      styled.indicators = [{ ...instance('rsi'), lineWidth }]
      expect(validateIndicatorPreferences(styled).indicators[0]?.lineWidth).toBe(lineWidth)
    }
  })

  it.each([
    ['版本', (value: Wire) => { value.version = 2 }],
    ['字符串版本', (value: Wire) => { value.version = '1' }],
    ['未知顶层字段', (value: Wire) => { Object.assign(value, { future: true }) }],
    ['缺少顶层字段', (value: Wire) => { Reflect.deleteProperty(value, 'favorites') }],
    ['字段数量相同但键不符', (value: Wire) => { Reflect.deleteProperty(value, 'favorites'); Object.assign(value, { unsupported: [] }) }],
    ['指标非数组', (value: Wire) => { Object.assign(value, { indicators: {} }) }],
    ['空指标项', (value: Wire) => { value.indicators = [null as never] }],
    ['未知指标', (value: Wire) => { value.indicators = [{ ...instance(), kind: 'smc' }] }],
    ['重复指标', (value: Wire) => { value.indicators = [instance(), instance()] }],
    ['多余实例字段', (value: Wire) => { value.indicators = [{ ...instance(), unsupported: true }] }],
    ['缺少实例字段', (value: Wire) => { const row = instance(); Reflect.deleteProperty(row, 'visible'); value.indicators = [row] }],
    ['可见性非布尔', (value: Wire) => { value.indicators = [{ ...instance(), visible: 1 }] }],
    ['颜色非数组', (value: Wire) => { value.indicators = [{ ...instance(), colors: '#112233' }] }],
    ['颜色数量不匹配', (value: Wire) => { value.indicators = [{ ...instance(), colors: ['#112233'] }] }],
    ['颜色格式错误', (value: Wire) => { value.indicators = [{ ...instance('rsi'), colors: ['red'] }] }],
    ['颜色非字符串', (value: Wire) => { value.indicators = [{ ...instance('rsi'), colors: [123] }] }],
    ['线宽越界', (value: Wire) => { value.indicators = [{ ...instance(), lineWidth: 5 }] }],
    ['小数线宽', (value: Wire) => { value.indicators = [{ ...instance(), lineWidth: 1.5 }] }],
    ['参数非对象', (value: Wire) => { value.indicators = [{ ...instance(), parameters: [] }] }],
    ['缺少参数', (value: Wire) => { value.indicators = [{ ...instance(), parameters: { period1: 5, period2: 10 } }] }],
    ['多余参数', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: 14, extra: 2 } }] }],
    ['空参数指标附加参数', (value: Wire) => { value.indicators = [{ ...instance('obv'), parameters: { period: 14 } }] }],
    ['周期为零', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: 0 } }] }],
    ['周期超过上限', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: 201 } }] }],
    ['周期小数', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: 1.5 } }] }],
    ['字符串周期', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: '14' } }] }],
    ['无穷周期', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: Infinity } }] }],
    ['NaN周期', (value: Wire) => { value.indicators = [{ ...instance('rsi'), parameters: { period: NaN } }] }],
    ['倍数下界', (value: Wire) => { value.indicators = [{ ...instance('boll'), parameters: { period: 20, multiplier: 0.09 } }] }],
    ['倍数上界', (value: Wire) => { value.indicators = [{ ...instance('boll'), parameters: { period: 20, multiplier: 20.1 } }] }],
    ['MACD相同快慢周期', (value: Wire) => { value.indicators = [{ ...instance('macd'), parameters: { fast: 12, slow: 12, signal: 9 } }] }],
    ['MACD快周期过大', (value: Wire) => { value.indicators = [{ ...instance('macd'), parameters: { fast: 26, slow: 12, signal: 9 } }] }],
    ['前高低非法周期', (value: Wire) => { value.indicators = [{ ...instance('previous-levels'), parameters: { period: '4h' } }] }],
    ['高周期非法周期', (value: Wire) => { value.indicators = [{ ...instance('higher-candles'), parameters: { period: '2h' } }] }],
    ['收藏非数组', (value: Wire) => { Object.assign(value, { favorites: 'ma' }) }],
    ['未知收藏', (value: Wire) => { value.favorites = ['unknown'] }],
    ['收藏非字符串', (value: Wire) => { value.favorites = [1] }],
    ['重复收藏', (value: Wire) => { value.favorites = ['smc', 'smc'] }],
    ['图表为空', (value: Wire) => { Object.assign(value, { chart: null }) }],
    ['图表多余字段', (value: Wire) => { value.chart.extra = true }],
    ['图表缺少字段', (value: Wire) => { Reflect.deleteProperty(value.chart, 'background') }],
    ['无效时区', (value: Wire) => { value.chart.timezone = 'Asia/Shanghai' }],
    ['图表颜色错误', (value: Wire) => { value.chart.gridColor = 'transparent' }],
    ['网格非布尔', (value: Wire) => { value.chart.showVerticalGrid = 'true' }],
  ] as const)('拒绝%s，不能把损坏字段默认为有效值', (_name, mutate) => {
    const value = wire()
    mutate(value)
    expect(() => validateIndicatorPreferences(value)).toThrow(indicatorText.invalidPreferences)
  })

  it.each([null, [], 'settings', 1])('拒绝非对象偏好 %#', (value) => {
    expect(() => validateIndicatorPreferences(value)).toThrow(indicatorText.invalidPreferences)
  })
})

describe('本地偏好持久化', () => {
  it('尚无设置时使用默认，无告警；持久化不改变当前设置', () => {
    const defaults = defaultIndicatorPreferences()
    expect(loadIndicatorPreferences(localStorage)).toEqual({ preferences: defaults, storageError: null })
    expect(saveIndicatorPreferences(localStorage, defaults)).toBe(true)
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(defaults)
    expect(defaults).toEqual(defaultIndicatorPreferences())
  })

  it.each(['{', '', 'null', '{"version":2}'])('本地损坏值 %s 恢复默认并显示原因', (raw) => {
    localStorage.setItem(key, raw)
    expect(loadIndicatorPreferences(localStorage)).toEqual({
      preferences: defaultIndicatorPreferences(), storageError: indicatorText.storageInvalid,
    })
  })

  it('没有存储权限时仍提供可用默认，读取失败与数据损坏分别报告', () => {
    expect(loadIndicatorPreferences(null)).toEqual({
      preferences: defaultIndicatorPreferences(), storageError: indicatorText.storageUnavailable,
    })
    expect(saveIndicatorPreferences(null, defaultIndicatorPreferences())).toBe(false)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('拒绝访问。', 'SecurityError') })
    expect(loadIndicatorPreferences(localStorage).storageError).toBe(indicatorText.storageUnavailable)
  })

  it('写入失败返回false，不阻止当前偏好继续使用', () => {
    const current = defaultIndicatorPreferences()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('空间不足。', 'QuotaExceededError') })
    expect(saveIndicatorPreferences(localStorage, current)).toBe(false)
    expect(current).toEqual(defaultIndicatorPreferences())
  })
})
