/** 版本化浏览器偏好的严格解析与存储失败处理。 */
import type { IndicatorChartStyle, IndicatorInstance, IndicatorKind, IndicatorPreferences } from '../indicators/types.ts'
import { createIndicatorInstance, indicatorDefinitions } from './indicator-catalog.ts'
import { parseIndicatorParameters } from '../indicators/parameters.ts'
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
function indicator(value: unknown): IndicatorInstance {
  const row = exact(value, ['kind', 'parameters', 'visible', 'colors', 'lineWidth'])
  const parsedKind = kind(row.kind)
  const template = createIndicatorInstance(parsedKind)
  if (!Array.isArray(row.colors) || row.colors.length !== template.colors.length) return invalid()
  const lineWidth = row.lineWidth
  if (lineWidth !== 1 && lineWidth !== 2 && lineWidth !== 3 && lineWidth !== 4) return invalid()
  return parseIndicatorParameters(row.parameters, { ...template, visible: boolean(row.visible), colors: row.colors.map(color), lineWidth })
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
