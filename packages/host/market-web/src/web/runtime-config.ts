/** 浏览器指标计算只接收Host显式注入的完整资源配置。 */
import type { IndicatorRuntimeConfig } from '../indicators/types.ts'
import { text } from './locale.ts'

/** 解析资源数值时拒绝隐式转换、小数、不安全整数和超出范围的值。 */
function boundedInteger(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(text.indicatorConfigInvalid)
  }
  return value
}

/**
 * 读取并严格校验指标计算的部署资源限制。
 * @param document - 含Host配置meta的页面文档。
 * @returns 完整且满足资源关系的指标配置。
 */
export function readIndicatorRuntimeConfig(document: Document): IndicatorRuntimeConfig {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="market-indicator-config"]')
  if (meta === null) throw new Error(text.indicatorConfigInvalid)
  let data: unknown
  try {
    data = JSON.parse(meta.content)
  } catch (error) {
    throw new Error(text.indicatorConfigInvalid, { cause: error })
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(text.indicatorConfigInvalid)
  if (!('maxCandles' in data) || !('warmupCandles' in data) || !('maxRegions' in data) || !('analytics' in data) || Object.keys(data).length !== 4) {
    throw new Error(text.indicatorConfigInvalid)
  }
  const maxCandles = boundedInteger(data.maxCandles, 1000, 100000)
  const warmupCandles = boundedInteger(data.warmupCandles, 200, 5000)
  const maxRegions = boundedInteger(data.maxRegions, 1, 1000)
  if (warmupCandles + 500 > maxCandles) throw new Error(text.indicatorConfigInvalid)
  const analytics = data.analytics
  if (typeof analytics !== 'object' || analytics === null || Array.isArray(analytics)
    || !('maxTrades' in analytics) || !('maxTradePages' in analytics)
    || !('maxTradeWindowMs' in analytics) || !('maxCells' in analytics) || Object.keys(analytics).length !== 4) {
    throw new Error(text.indicatorConfigInvalid)
  }
  return { maxCandles, warmupCandles, maxRegions, analytics: {
    maxTrades: boundedInteger(analytics.maxTrades, 1000, 1000000),
    maxTradePages: boundedInteger(analytics.maxTradePages, 1, 100),
    maxTradeWindowMs: boundedInteger(analytics.maxTradeWindowMs, 60000, 172800000),
    maxCells: boundedInteger(analytics.maxCells, 1, 100000),
  } }
}
