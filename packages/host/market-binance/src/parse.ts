/** 验证币安公开响应，并保留两种产品不同的成交单位。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MarketAmount, MarketContract, MarketContractId, MarketProduct, MarketTicker } from './types.ts'

function invalid(field: string): never {
  throw new Error(`行情响应字段 ${field} 无效`)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(field)
  return value as Record<string, unknown>
}

function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) invalid(field)
  return value
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(field)
  return value
}

function numeric(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function nonnegative(value: unknown): number | null {
  const parsed = numeric(value)
  return parsed !== null && parsed >= 0 ? parsed : null
}

function amount(value: unknown, unit: string, kind: MarketAmount['kind']): MarketAmount | null {
  const parsed = nonnegative(value)
  return parsed === null ? null : { value: parsed, unit, kind }
}

function quote(product: MarketProduct, entry: Record<string, unknown>, base: string, asset: string): MarketTicker {
  const closeTime = nonnegative(entry.closeTime)
  return {
    lastPrice: nonnegative(entry.lastPrice),
    priceChangePercent: numeric(entry.priceChangePercent),
    highPrice: nonnegative(entry.highPrice),
    lowPrice: nonnegative(entry.lowPrice),
    volume: product === 'usdm'
      ? amount(entry.volume, base, 'base-asset')
      : amount(entry.volume, 'contract', 'contracts'),
    quoteVolume: product === 'usdm' ? amount(entry.quoteVolume, asset, 'quote-asset') : null,
    baseVolume: product === 'coinm' ? amount(entry.baseVolume, base, 'base-asset') : null,
    closeTime: closeTime !== null && Number.isSafeInteger(closeTime) ? closeTime : null,
  }
}

/**
 * 验证两个响应并按完整 symbol 关联。
 * @param product - 独立的合约产品。
 * @param exchangeInfo - exchangeInfo 的外部 JSON。
 * @param ticker24hr - ticker/24hr 的外部 JSON。
 * @returns 已验证的可交易合约；无报价的合约保留 null。
 */
export function parseMarket(product: MarketProduct, exchangeInfo: unknown, ticker24hr: unknown): MarketContract[] {
  const exchange = record(exchangeInfo, 'exchangeInfo')
  const prices = new Map<string, Record<string, unknown>>()
  for (const value of array(ticker24hr, 'ticker/24hr')) {
    const price = record(value, 'ticker/24hr[]')
    prices.set(text(price.symbol, 'ticker.symbol'), price)
  }
  const contracts: MarketContract[] = []
  for (const value of array(exchange.symbols, 'exchangeInfo.symbols')) {
    const entry = record(value, 'exchangeInfo.symbols[]')
    const statusField = product === 'usdm' ? 'status' : 'contractStatus'
    if (text(entry[statusField], statusField) !== 'TRADING') continue
    const symbol = text(entry.symbol, 'symbol')
    const baseAsset = text(entry.baseAsset, 'baseAsset')
    const quoteAsset = text(entry.quoteAsset, 'quoteAsset')
    const category = entry.underlyingType === undefined ? null : text(entry.underlyingType, 'underlyingType')
    const labels = entry.underlyingSubType === undefined
      ? []
      : array(entry.underlyingSubType, 'underlyingSubType').map(value => text(value, 'underlyingSubType[]'))
    const price = prices.get(symbol)
    contracts.push({
      id: brandString<MarketContractId>(`${product}:${symbol}`), product, symbol,
      pair: text(entry.pair, 'pair'), baseAsset, quoteAsset,
      marginAsset: text(entry.marginAsset, 'marginAsset'), contractType: text(entry.contractType, 'contractType'),
      category, labels, ticker: price ? quote(product, price, baseAsset, quoteAsset) : null,
    })
  }
  return contracts
}
