/** 原生参数覆盖补齐默认值，完整保存参数仍逐键校验。 */
import { describe, expect, it } from 'vitest'
import { createIndicatorInstance, indicatorDefinitions } from '../src/indicators/catalog.ts'
import { parseIndicatorParameters, resolveIndicatorInstance } from '../src/indicators/parameters.ts'
import { indicatorParameterRange } from '../src/indicators/parameter-ranges.ts'
import * as webCatalog from '../src/web/indicator-catalog.ts'
import * as webParameters from '../src/web/indicator-parameters.ts'
import { indicatorText } from '../src/web/locales/indicators.ts'

describe('共享指标参数解析', () => {
  it('浏览器旧入口直接复用共享目录、范围与解析函数', () => {
    expect(webCatalog.createIndicatorInstance).toBe(createIndicatorInstance)
    expect(webCatalog.indicatorDefinitions).toBe(indicatorDefinitions)
    expect(webParameters.indicatorParameterRange).toBe(indicatorParameterRange)
    expect(webParameters.resolveIndicatorInstance).toBe(resolveIndicatorInstance)
    expect(webParameters.parseIndicatorParameters).toBe(parseIndicatorParameters)
  })

  it('全部可用目录ID解析为独立默认实例', () => {
    for (const definition of indicatorDefinitions.filter(item => item.availability === 'available')) {
      const expected = createIndicatorInstance(definition.kind!)
      const first = resolveIndicatorInstance(definition.id)
      const second = resolveIndicatorInstance(definition.id, {})
      expect(first).toEqual(expected)
      expect(second).toEqual(expected)
      expect(first).not.toBe(second)
      expect(first.parameters).not.toBe(second.parameters)
      expect(first.colors).not.toBe(second.colors)
    }
  })

  it('部分参数覆盖保留其余默认值和输入小数精度', () => {
    expect(resolveIndicatorInstance('macd', { signal: 7 }).parameters).toEqual({ fast: 12, slow: 26, signal: 7 })
    expect(resolveIndicatorInstance('qqe', { multiplier: 4.2367 }).parameters).toEqual({ period: 14, smoothing: 5, multiplier: 4.2367 })
    expect(resolveIndicatorInstance('alphatrend', { momentum: 'rsi' }).parameters).toEqual({ period: 14, multiplier: 1, momentum: 'rsi' })
  })

  it('覆盖参数和结果不改变默认值或后续实例', () => {
    const overrides = { period: 21 }
    const parsed = resolveIndicatorInstance('rsi', overrides)
    overrides.period = 30
    expect(parsed.parameters).toEqual({ period: 21 })
    expect(parsed.parameters).not.toBe(overrides)
    expect(resolveIndicatorInstance('rsi')).toEqual(createIndicatorInstance('rsi'))
  })

  it.each(indicatorDefinitions.filter(item => item.availability !== 'available').map(item => item.id))('拒绝未开放目录ID %s', (id) => {
    expect(() => resolveIndicatorInstance(id)).toThrow(/指标尚未开放/)
  })

  it.each(['unknown', '', 'RSI', 'constructor', 'toString', '__proto__'])('拒绝未知目录ID %s', (id) => {
    expect(() => resolveIndicatorInstance(id)).toThrow(/未知指标/)
  })

  it.each([null, [], '14', 14, true])('拒绝非对象参数覆盖 %#', (overrides) => {
    expect(() => resolveIndicatorInstance('rsi', overrides)).toThrow(indicatorText.invalidPreferences)
  })

  it.each([
    ['多余键', 'rsi', { extra: 2 }],
    ['无参数指标出现键', 'volume', { period: 14 }],
    ['字符串周期', 'rsi', { period: '14' }],
    ['空周期', 'rsi', { period: null }],
    ['未定义周期', 'rsi', { period: undefined }],
    ['非有限周期', 'rsi', { period: Infinity }],
    ['NaN周期', 'rsi', { period: NaN }],
    ['小数周期', 'rsi', { period: 1.5 }],
    ['周期下界', 'rsi', { period: 0 }],
    ['周期上界', 'rsi', { period: 201 }],
    ['倍数下界', 'boll', { multiplier: 0.09 }],
    ['倍数上界', 'boll', { multiplier: 20.1 }],
    ['低周期来源', 'previous-levels', { period: '4h' }],
    ['未知来源周期', 'mtf-macd', { timeframe: '15m' }],
    ['未知动量枚举', 'alphatrend', { momentum: 'volume' }],
    ['范围内非法开盘窗口', 'opening-range', { minutes: 45 }],
    ['SMT合约小写', 'smt-divergence', { peerSymbol: 'ethusdt' }],
    ['SMT合约含空格', 'smt-divergence', { peerSymbol: ' ETHUSDT' }],
    ['SMT合约尾随换行', 'smt-divergence', { peerSymbol: 'ETHUSDT\n' }],
    ['SMT合约尾随回车换行', 'smt-divergence', { peerSymbol: 'ETHUSDT\r\n' }],
  ] as const)('拒绝%s', (_label, id, overrides) => {
    expect(() => resolveIndicatorInstance(id, overrides)).toThrow(indicatorText.invalidPreferences)
  })

  it.each([
    ['MACD快周期覆盖超过默认慢周期', 'macd', { fast: 30 }],
    ['SMI快慢周期相等', 'smi-ergodic', { fast: 20 }],
    ['AO快慢周期逆序', 'ao', { fast: 35 }],
    ['多周期MACD快慢周期逆序', 'mtf-macd', { slow: 10 }],
    ['BBI周期未递增', 'bbi', { period2: 3 }],
    ['一目转换线超过基准线', 'ichimoku', { conversion: 27 }],
    ['一目基准线超过跨度', 'ichimoku', { base: 53 }],
    ['SAR最大值低于默认初始值', 'sar', { maximum: 0.01 }],
    ['SAR增量超过最大值', 'sar', { step: 0.3 }],
    ['RSI背离间隔逆序', 'indicator-divergence', { minSeparation: 61 }],
    ['CVD背离间隔逆序', 'cvd-divergence', { maxSeparation: 4 }],
    ['SMT背离间隔逆序', 'smt-divergence', { minSeparation: 61 }],
    ['多周期来源重复', 'multi-timeframe-structure', { period1: '4h' }],
    ['多周期来源逆序', 'multi-timeframe-structure', { period2: '1w' }],
  ] as const)('合并默认参数后拒绝%s', (_label, id, overrides) => {
    expect(() => resolveIndicatorInstance(id, overrides)).toThrow(indicatorText.invalidPreferences)
  })

  it('按现有组合规则接受等值边界与来源升序', () => {
    expect(resolveIndicatorInstance('macd', { fast: 30, slow: 40 }).parameters).toEqual({ fast: 30, slow: 40, signal: 9 })
    expect(resolveIndicatorInstance('ichimoku', { conversion: 26, base: 26, span: 26 }).parameters)
      .toEqual({ conversion: 26, base: 26, span: 26, displacement: 26 })
    expect(resolveIndicatorInstance('sar', { start: 0.2, step: 0.2 }).parameters).toEqual({ start: 0.2, step: 0.2, maximum: 0.2 })
    expect(resolveIndicatorInstance('cvd-divergence', { minSeparation: 60 }).parameters)
      .toEqual({ left: 3, right: 3, minSeparation: 60, maxSeparation: 60 })
    expect(resolveIndicatorInstance('multi-timeframe-structure', { period1: '1d', period2: '1w', period3: '1M' }).parameters)
      .toEqual({ period1: '1d', period2: '1w', period3: '1M', left: 3, right: 3 })
    expect(resolveIndicatorInstance('ma', { period1: 20, period2: 10 }).parameters).toEqual({ period1: 20, period2: 10, period3: 20 })
  })

  it('完整参数解析保留样式并创建独立参数对象', () => {
    const template = { ...createIndicatorInstance('boll'), visible: false, lineWidth: 4 as const }
    const parameters = { period: 30, multiplier: 1.2345 }
    const parsed = parseIndicatorParameters(parameters, template)
    expect(parsed).toEqual({ ...template, parameters })
    expect(parsed.parameters).not.toBe(parameters)
  })

  it.each([
    ['缺失参数', { period: 20 }],
    ['等量未知参数替换', { period: 20, unsupported: 2 }],
    ['附加参数', { period: 20, multiplier: 2, extra: 1 }],
  ])('完整保存参数拒绝%s，部分覆盖才补默认值', (_label, parameters) => {
    expect(() => parseIndicatorParameters(parameters, createIndicatorInstance('boll'))).toThrow(indicatorText.invalidPreferences)
  })
})
