/** K 线响应解析与面向消费者的诊断。 */
import type { MarketCandle, MarketContract } from './types.ts'

/** K 线读取失败；消费者可按 code 区分禁用、未知合约和来源不可用。 */
export class CandleDataError extends Error {
  /**
   * 创建一条可映射到传输状态的中文诊断。
   * @param code - 失败类别。
   * @param message - 面向诊断的中文说明。
   */
  constructor(readonly code: 'disabled' | 'not-found' | 'unavailable', message: string) {
    super(message)
    this.name = 'CandleDataError'
  }
}

function invalid(field: string): never {
  throw new CandleDataError('unavailable', `K 线响应字段 ${field} 无效`)
}

function numeric(value: unknown, field: string): number {
  if (typeof value !== 'number' && typeof value !== 'string') invalid(field)
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) invalid(field)
  const result = Number(value)
  if (!Number.isFinite(result) || result < 0) invalid(field)
  return result
}

function time(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(field)
  return value
}

function takerVolume(entry: readonly unknown[], index: number, total: number, field: string): number | null {
  if (entry.length <= index) return null
  const value = numeric(entry[index], field)
  if (value > total) invalid(field)
  return value
}

/**
 * 解析币安原始 K 线，按开盘时间升序去重；同一时间保留最后一条记录。
 * @param contract - 已由共享快照确认的完整合约及成交资产。
 * @param response - klines 返回的外部 JSON。
 * @returns 已验证的 K 线；无历史数据时返回空数组。
 */
export function parseCandles(contract: MarketContract, response: unknown): MarketCandle[] {
  if (!Array.isArray(response)) invalid('klines')
  const candles = new Map<number, MarketCandle>()
  for (const entry of response) {
    if (!Array.isArray(entry) || entry.length < 8) invalid('klines[]')
    const openTime = time(entry[0], 'openTime')
    const closeTime = time(entry[6], 'closeTime')
    const open = numeric(entry[1], 'open')
    const high = numeric(entry[2], 'high')
    const low = numeric(entry[3], 'low')
    const close = numeric(entry[4], 'close')
    if (closeTime < openTime || low > Math.min(open, close) || high < Math.max(open, close) || low > high) invalid('OHLC/time')
    const volume = numeric(entry[5], 'volume')
    const assetVolume = numeric(entry[7], 'assetVolume')
    const takerBase = takerVolume(entry, 9, volume, 'takerBuyVolume')
    const takerQuote = takerVolume(entry, 10, assetVolume, 'takerBuyAssetVolume')
    candles.set(openTime, {
      openTime, closeTime, open, high, low, close,
      volume: contract.product === 'usdm'
        ? { value: volume, unit: contract.baseAsset, kind: 'base-asset' }
        : { value: volume, unit: 'contract', kind: 'contracts' },
      quoteVolume: contract.product === 'usdm' ? { value: assetVolume, unit: contract.quoteAsset, kind: 'quote-asset' } : null,
      baseVolume: contract.product === 'coinm' ? { value: assetVolume, unit: contract.baseAsset, kind: 'base-asset' } : null,
      takerBuyVolume: contract.product === 'usdm' && takerBase !== null ? { value: takerBase, unit: contract.baseAsset, kind: 'base-asset' } : null,
      takerBuyQuoteVolume: contract.product === 'usdm' && takerQuote !== null ? { value: takerQuote, unit: contract.quoteAsset, kind: 'quote-asset' } : null,
    })
  }
  return [...candles.values()].sort((left, right) => left.openTime - right.openTime)
}
