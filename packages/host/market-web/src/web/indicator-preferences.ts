/** 版本化浏览器偏好的严格解析与存储失败处理。 */
import type { IndicatorChartStyle, IndicatorInstance, IndicatorKind, IndicatorPreferences } from '../indicators/types.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { createIndicatorInstance, indicatorDefinitions } from './indicator-catalog.ts'
import { indicatorParameterRange } from './indicator-parameters.ts'
import { indicatorText } from './locales/indicators.ts'

const storageKey = 'dsh-market-indicators-v1'
const catalogIds = new Set(indicatorDefinitions.map(item => item.id))
const chartFields = ['timezone', 'background', 'gridColor', 'upColor', 'downColor', 'crosshairColor',
  'axisTextColor', 'showVerticalGrid', 'showHorizontalGrid']

function invalid(): never { throw new Error(indicatorText.invalidPreferences) }
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()
}
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const row = record(value)
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) return invalid()
  return row
}
function boolean(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid() }
function color(value: unknown): string { return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value : invalid() }
function kind(value: unknown): IndicatorKind {
  for (const item of indicatorDefinitions) if (item.kind !== null && item.kind === value) return item.kind
  return invalid()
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
function withParameters(value: unknown, template: IndicatorInstance): IndicatorInstance {
  const row = exact(value, Object.keys(template.parameters))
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
      if (typeof peerSymbol !== 'string' || !/^[A-Z0-9_]{1,80}$/.test(peerSymbol)) return invalid()
      const minSeparation = n('minSeparation'), maxSeparation = n('maxSeparation')
      if (minSeparation > maxSeparation) return invalid()
      return { ...template, parameters: { peerSymbol, left: n('left'), right: n('right'), minSeparation, maxSeparation } }
    }
    /* v8 ignore next -- 目录已校验kind，封闭联合的全部种类均在上方解析；TypeScript穷尽检查保留新增种类的编译错误。 */
    default: return assertNever(template)
  }
}
function indicator(value: unknown): IndicatorInstance {
  const row = exact(value, ['kind', 'parameters', 'visible', 'colors', 'lineWidth'])
  const parsedKind = kind(row.kind)
  const template = createIndicatorInstance(parsedKind)
  if (!Array.isArray(row.colors) || row.colors.length !== template.colors.length) return invalid()
  const lineWidth = row.lineWidth
  if (lineWidth !== 1 && lineWidth !== 2 && lineWidth !== 3 && lineWidth !== 4) return invalid()
  return withParameters(row.parameters, { ...template, visible: boolean(row.visible), colors: row.colors.map(color), lineWidth })
}
function chart(value: unknown): IndicatorChartStyle {
  const row = exact(value, chartFields)
  const timezone = row.timezone
  if (timezone !== 'utc' && timezone !== 'local') return invalid()
  return { timezone, background: color(row.background), gridColor: color(row.gridColor), upColor: color(row.upColor),
    downColor: color(row.downColor), crosshairColor: color(row.crosshairColor), axisTextColor: color(row.axisTextColor),
    showVerticalGrid: boolean(row.showVerticalGrid), showHorizontalGrid: boolean(row.showHorizontalGrid) }
}
/**
 * 创建默认偏好。
 * @returns 独立的默认设置。
 */
export function defaultIndicatorPreferences(): IndicatorPreferences {
  return { version: 1, indicators: (['volume', 'boll', 'macd', 'kdj'] as const).map(createIndicatorInstance), favorites: [],
    chart: { timezone: 'local', background: '#ffffff', gridColor: '#f0f2f6', upColor: '#109e7c', downColor: '#e84d64',
      crosshairColor: '#8a96a6', axisTextColor: '#667085', showVerticalGrid: true, showHorizontalGrid: true } }
}
/**
 * 校验偏好JSON。
 * @param value - 存储读取或设置面板提供的值。
 * @returns 与输入不共享可变对象的有效偏好。
 */
export function validateIndicatorPreferences(value: unknown): IndicatorPreferences {
  const row = exact(value, ['version', 'indicators', 'favorites', 'chart'])
  if (row.version !== 1 || !Array.isArray(row.indicators) || !Array.isArray(row.favorites)) return invalid()
  const indicators = row.indicators.map(indicator)
  const favorites = row.favorites.map((value: unknown) => typeof value === 'string' && catalogIds.has(value) ? value : invalid())
  if (new Set(indicators.map(item => item.kind)).size !== indicators.length || new Set(favorites).size !== favorites.length) {
    return invalid()
  }
  return { version: 1, indicators, favorites, chart: chart(row.chart) }
}
/**
 * 读取偏好。
 * @param storage - 当前浏览器存储；权限失败时传null。
 * @returns 有效设置和可见的存储诊断。
 */
export function loadIndicatorPreferences(storage: Storage | null): { preferences: IndicatorPreferences; storageError: string | null } {
  if (storage === null) return { preferences: defaultIndicatorPreferences(), storageError: indicatorText.storageUnavailable }
  let raw: string | null
  try {
    raw = storage.getItem(storageKey)
  } catch (_error) {
    return { preferences: defaultIndicatorPreferences(), storageError: indicatorText.storageUnavailable }
  }
  if (raw === null) return { preferences: defaultIndicatorPreferences(), storageError: null }
  try {
    return { preferences: validateIndicatorPreferences(JSON.parse(raw)), storageError: null }
  } catch (_error) {
    return { preferences: defaultIndicatorPreferences(), storageError: indicatorText.storageInvalid }
  }
}
/**
 * 保存偏好。
 * @param storage - 当前浏览器存储；权限失败时传null。
 * @param preferences - 当前有效设置。
 * @returns 是否成功保存；失败不修改当前设置。
 */
export function saveIndicatorPreferences(storage: Storage | null, preferences: IndicatorPreferences): boolean {
  if (storage === null) return false
  try {
    storage.setItem(storageKey, JSON.stringify(validateIndicatorPreferences(preferences)))
    return true
  } catch (_error) {
    return false
  }
}
