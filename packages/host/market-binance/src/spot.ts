/** 按现货交易对元数据解析公开K线及主动买量，结果保持独立现货身份。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { CandleDataError, parseCandles } from './candles.ts'
import type { MarketSpotCandles } from './analytics-types.ts'
import type { MarketContract, MarketContractId } from './types.ts'

function invalid(field: string): never {
  throw new CandleDataError('unavailable', `现货响应字段 ${field} 无效`)
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid(field)
  return value as Record<string, unknown>
}

function asset(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) return invalid(field)
  return value
}

/**
 * 用同一完整symbol的现货元数据确认资产单位，再解析真实K线；不会返回合约产品身份。
 * @param symbol - 服务已校验的完整现货交易对代码。
 * @param exchangeInfoRaw - 现货exchangeInfo的外部JSON。
 * @param klinesRaw - 现货klines的外部JSON。
 * @param updatedAt - 本次读取完成的Unix毫秒时间。
 * @returns 资产单位明确的现货K线；未知或未交易的交易对拒绝读取。
 */
export function parseSpotCandles(symbol: string, exchangeInfoRaw: unknown, klinesRaw: unknown, updatedAt: number): MarketSpotCandles {
  const exchange = object(exchangeInfoRaw, 'exchangeInfo')
  if (!Array.isArray(exchange.symbols)) return invalid('symbols')
  const matches = exchange.symbols.map(entry => object(entry, 'symbols[]')).filter(entry => entry.symbol === symbol)
  if (matches.length > 1) return invalid('symbol')
  const entry = matches[0]
  if (entry === undefined || entry.status !== 'TRADING') throw new CandleDataError('not-found', `现货交易对 ${symbol} 不存在或未交易`)
  const baseAsset = asset(entry.baseAsset, 'baseAsset')
  const quoteAsset = asset(entry.quoteAsset, 'quoteAsset')
  // 仅复用基础币量/报价成交额的元组解析；内部单位描述不进入现货响应。
  const units: MarketContract = { id: brandString<MarketContractId>(`usdm:${symbol}`), product: 'usdm', symbol, pair: symbol,
    baseAsset, quoteAsset, marginAsset: quoteAsset, contractType: 'PERPETUAL', category: null, labels: [], ticker: null }
  return { symbol, baseAsset, quoteAsset, candles: parseCandles(units, klinesRaw), updatedAt }
}
