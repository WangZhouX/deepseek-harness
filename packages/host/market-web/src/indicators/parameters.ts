/** 原生调用与浏览器偏好共用的严格参数解析。 */
import type { IndicatorInstance } from './types.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { createIndicatorInstance, indicatorDefinitions } from './catalog.ts'
import { indicatorParameterRange } from './parameter-ranges.ts'
import { indicatorText } from '../web/locales/indicators.ts'

/**
 * 按可用目录ID创建实例，并在合并默认参数后严格校验覆盖值。
 * @param id - 完整目录中的可用指标ID；未知或尚未开放的项目会失败。
 * @param overrides - 可选的参数覆盖对象；只允许该指标已有的参数键。
 * @returns 样式和参数均独立的有效指标实例。
 */
export function resolveIndicatorInstance(id: string, overrides?: unknown): IndicatorInstance {
  const definition = indicatorDefinitions.find(item => item.id === id)
  if (definition === undefined) throw new Error(`未知指标：${id}。`)
  if (definition.availability !== 'available' || definition.kind === null) {
    throw new Error(`指标尚未开放：${id}。${definition.reason ?? ''}`)
  }
  const template = createIndicatorInstance(definition.kind)
  const parameters = overrides === undefined ? {} : record(overrides)
  return parseIndicatorParameters({ ...template.parameters, ...parameters }, template)
}

function invalid(): never { throw new Error(indicatorText.invalidPreferences) }
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()
}
function number(value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return invalid()
  const range = indicatorParameterRange(key)
  if (value < range.min || value > range.max || (range.integer && !Number.isInteger(value))) return invalid()
  return value
}
function higherPeriod(value: unknown): '1h' | '4h' | '1d' | '1w' | '1M' {
  const period = (['1h', '4h', '1d', '1w', '1M'] as const).find(period => period === value)
  return period === undefined ? invalid() : period
}
/**
 * 按模板种类校验完整参数；缺少、额外、非法数值或组合均失败。
 * @param value - 必须包含模板全部参数键的输入值。
 * @param template - 提供指标种类、参数键和保留样式的实例。
 * @returns 保留模板样式并使用独立有效参数对象的实例。
 */
export function parseIndicatorParameters(value: unknown, template: IndicatorInstance): IndicatorInstance {
  const row = record(value)
  const keys = Object.keys(template.parameters)
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) return invalid()
  const n = (key: string): number => number(row[key], key)
  switch (template.kind) {
    case 'volume': case 'obv': case 'vwap': case 'fvg': case 'gmma': case 'futures-net-inflow': case 'spot-net-inflow':
      return { ...template, parameters: {} }
    case 'ma': return { ...template, parameters: {
      period1: n('period1'), period2: n('period2'), period3: n('period3'),
    } }
    case 'ema': return { ...template, parameters: { period1: n('period1'), period2: n('period2') } }
    case 'bbi': {
      const period1 = n('period1'), period2 = n('period2'), period3 = n('period3'), period4 = n('period4')
      if (period1 >= period2 || period2 >= period3 || period3 >= period4) return invalid()
      return { ...template, parameters: { period1, period2, period3, period4 } }
    }
    case 'boll': case 'supertrend': case 'chandelier': case 'linreg-channel': case 'ut-bot': return { ...template, parameters: {
      period: n('period'), multiplier: n('multiplier'),
    } }
    case 'macd': case 'smi-ergodic': {
      const fast = n('fast'), slow = n('slow'), signal = n('signal')
      if (fast >= slow) return invalid()
      return { ...template, parameters: { fast, slow, signal } }
    }
    case 'kdj': return { ...template, parameters: { period: n('period'), k: n('k'), d: n('d') } }
    case 'rsi': case 'atr': case 'hma': case 'sma': case 'tma': case 'donchian': case 'cci': case 'mfi': case 'wr':
    case 'roc': case 'volume-ratio': case 'cmf': case 'fisher': return { ...template, parameters: { period: n('period') } }
    case 'atr-channel': case 'keltner': return { ...template, parameters: {
      period: n('period'), atrPeriod: n('atrPeriod'), multiplier: n('multiplier'),
    } }
    case 'nw-envelope': return { ...template, parameters: { period: n('period'), bandwidth: n('bandwidth'), multiplier: n('multiplier') } }
    case 'ichimoku': {
      const conversion = n('conversion'), base = n('base'), span = n('span'), displacement = n('displacement')
      if (conversion > base || base > span) return invalid()
      return { ...template, parameters: { conversion, base, span, displacement } }
    }
    case 'dmi': case 'adx': return { ...template, parameters: { period: n('period'), signal: n('signal') } }
    case 'stoch-rsi': return { ...template, parameters: { period: n('period'), stochPeriod: n('stochPeriod'), k: n('k'), d: n('d') } }
    case 'skdj': return { ...template, parameters: { period: n('period'), smooth: n('smooth') } }
    case 'ao': {
      const fast = n('fast'), slow = n('slow')
      if (fast >= slow) return invalid()
      return { ...template, parameters: { fast, slow } }
    }
    case 'sar': {
      const start = n('start'), step = n('step'), maximum = n('maximum')
      if (start > maximum || step > maximum) return invalid()
      return { ...template, parameters: { start, step, maximum } }
    }
    case 'squeeze': return { ...template, parameters: {
      period: n('period'), multiplier: n('multiplier'), kcPeriod: n('kcPeriod'), kcMultiplier: n('kcMultiplier'),
    } }
    case 'wavetrend': return { ...template, parameters: { channel: n('channel'), average: n('average'), signal: n('signal') } }
    case 'qqe': return { ...template, parameters: { period: n('period'), smoothing: n('smoothing'), multiplier: n('multiplier') } }
    case 'vfi': return { ...template, parameters: {
      period: n('period'), coefficient: n('coefficient'), volumeMultiplier: n('volumeMultiplier'), signal: n('signal'),
    } }
    case 'vix-fix': return { ...template, parameters: {
      period: n('period'), bandPeriod: n('bandPeriod'), multiplier: n('multiplier'), rangePeriod: n('rangePeriod'), percentile: n('percentile'),
    } }
    case 'previous-levels': case 'pivots': case 'key-levels': {
      const period = (['1d', '1w', '1M'] as const).find(period => period === row.period)
      return period === undefined ? invalid() : { ...template, parameters: { period } }
    }
    case 'higher-candles': return { ...template, parameters: { period: higherPeriod(row.period) } }
    case 'mtf-macd': {
      const fast = n('fast'), slow = n('slow'), signal = n('signal')
      if (fast >= slow) return invalid()
      return { ...template, parameters: { timeframe: higherPeriod(row.timeframe), fast, slow, signal } }
    }
    case 'mtf-supertrend': return { ...template, parameters: {
      timeframe: higherPeriod(row.timeframe), period: n('period'), multiplier: n('multiplier'),
    } }
    case 'alphatrend': {
      const momentum = row.momentum
      if (momentum !== 'mfi' && momentum !== 'rsi') return invalid()
      return { ...template, parameters: { period: n('period'), multiplier: n('multiplier'), momentum } }
    }
    case 'halftrend': return { ...template, parameters: { amplitude: n('amplitude'), atrPeriod: n('atrPeriod'), channelDeviation: n('channelDeviation') } }
    case 'pivot-supertrend': return { ...template, parameters: { pivotPeriod: n('pivotPeriod'), atrPeriod: n('atrPeriod'), multiplier: n('multiplier') } }
    case 'support-resistance': return { ...template, parameters: { left: n('left'), right: n('right'), atrPeriod: n('atrPeriod'), multiplier: n('multiplier') } }
    case 'trendline-breakout': case 'dow': case 'sweep-reversal': return { ...template, parameters: { left: n('left'), right: n('right') } }
    case 'indicator-divergence': {
      const minSeparation = n('minSeparation'), maxSeparation = n('maxSeparation')
      if (minSeparation > maxSeparation) return invalid()
      return { ...template, parameters: { left: n('left'), right: n('right'), period: n('period'), minSeparation, maxSeparation } }
    }
    case 'cvd-divergence': {
      const minSeparation = n('minSeparation'), maxSeparation = n('maxSeparation')
      if (minSeparation > maxSeparation) return invalid()
      return { ...template, parameters: { left: n('left'), right: n('right'), minSeparation, maxSeparation } }
    }
    case 'patterns': return { ...template, parameters: {
      left: n('left'), right: n('right'), tolerance: n('tolerance'), lookback: n('lookback'), dojiRatio: n('dojiRatio'), shadowRatio: n('shadowRatio'),
    } }
    case 'opening-range': {
      const minutes = n('minutes')
      if (![15, 30, 60, 120, 240].includes(minutes)) return invalid()
      return { ...template, parameters: { minutes } }
    }
    case 'multi-timeframe-structure': {
      const period1 = higherPeriod(row.period1), period2 = higherPeriod(row.period2), period3 = higherPeriod(row.period3)
      const periods = ['1h', '4h', '1d', '1w', '1M']
      if (periods.indexOf(period1) >= periods.indexOf(period2) || periods.indexOf(period2) >= periods.indexOf(period3)) return invalid()
      return { ...template, parameters: { period1, period2, period3, left: n('left'), right: n('right') } }
    }
    case 'swing-volume-profile': return { ...template, parameters: { bars: n('bars'), bins: n('bins'), left: n('left'), right: n('right') } }
    case 'footprint': return { ...template, parameters: { bars: n('bars'), bins: n('bins') } }
    case 'footprint-statistics': return { ...template, parameters: { bars: n('bars') } }
    case 'large-orders': return { ...template, parameters: { threshold: n('threshold') } }
    case 'tpo': return { ...template, parameters: { bars: n('bars'), bins: n('bins'), sessionMinutes: n('sessionMinutes') } }
    case 'orderbook-profile': case 'liquidity-heatmap': case 'limit-order-heatmap': return { ...template, parameters: {
      bins: n('bins'), rangePercent: n('rangePercent'),
    } }
    case 'large-order-net-positions': return { ...template, parameters: { threshold: n('threshold'), rangePercent: n('rangePercent') } }
    case 'max-pain': return { ...template, parameters: { expiryRank: n('expiryRank') } }
    case 'smt-divergence': {
      const peerSymbol = row.peerSymbol
      if (typeof peerSymbol !== 'string' || !/^[A-Z0-9_]{1,80}(?![\s\S])/.test(peerSymbol)) return invalid()
      const minSeparation = n('minSeparation'), maxSeparation = n('maxSeparation')
      if (minSeparation > maxSeparation) return invalid()
      return { ...template, parameters: { peerSymbol, left: n('left'), right: n('right'), minSeparation, maxSeparation } }
    }
    /* v8 ignore next -- 目录已校验kind，封闭联合的全部种类均在上方解析；TypeScript穷尽检查保留新增种类的编译错误。 */
    default: return assertNever(template)
  }
}
