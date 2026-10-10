/** 单一到期日的期权元信息、真实持仓量与公开查询日期。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { CandleDataError } from './candles.ts'
import type { MarketOptionChain, MarketOptionContract, MarketOptionSymbol } from './analytics-types.ts'

type Underlying = MarketOptionChain['underlying']
type OptionMetadata = Omit<MarketOptionContract, 'openInterest'>

function invalid(field: string): never {
  throw new CandleDataError('unavailable', `期权响应字段 ${field} 无效`)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(field)
  return value as Record<string, unknown>
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) return invalid(field)
  return value
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) return invalid(field)
  return value
}

function quantity(value: unknown, field: string): number {
  if (typeof value !== 'number' && typeof value !== 'string') return invalid(field)
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return invalid(field)
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return invalid(field)
  return parsed
}

function timestamp(value: unknown, field: string, allowString: boolean): number {
  if (!allowString && typeof value !== 'number') return invalid(field)
  const parsed = quantity(value, field)
  if (!Number.isSafeInteger(parsed) || !Number.isFinite(new Date(parsed).getTime())) return invalid(field)
  return parsed
}

function expiration(expiryDate: number): string {
  const date = new Date(expiryDate)
  return `${String(date.getUTCFullYear()).slice(-2)}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
}

function underlyingAsset(underlying: string): Underlying {
  if (underlying !== 'BTC' && underlying !== 'ETH') throw new CandleDataError('not-found', '首版期权持仓仅支持已核实单位的BTC和ETH')
  return underlying
}

function optionMetadata(entry: Record<string, unknown>, underlying: Underlying, expiryDate: number): OptionMetadata {
  const symbol = text(entry.symbol, 'symbol')
  const match = /^(BTC|ETH)-(\d{6})-(\d+(?:\.\d+)?)-(C|P)$/.exec(symbol)
  const strike = quantity(entry.strikePrice, 'strikePrice')
  const side = entry.side
  if (strike === 0 || (side !== 'CALL' && side !== 'PUT') || entry.unit !== 1 || entry.quoteAsset !== 'USDT') return invalid('optionSymbol')
  if (match === null || match[1] !== underlying || match[2] !== expiration(expiryDate) || Number(match[3]) !== strike
    || match[4] !== (side === 'CALL' ? 'C' : 'P')) return invalid('symbol/expiryDate/side/strikePrice')
  return { symbol: brandString<MarketOptionSymbol>(symbol), strike, side, expiryDate, unit: 1 }
}

function metadata(underlying: Underlying, exchangeInfoRaw: unknown, now: number): readonly OptionMetadata[] {
  const exchange = record(exchangeInfoRaw, 'exchangeInfo')
  const mappings = list(exchange.optionContracts, 'optionContracts').map(value => record(value, 'optionContracts[]'))
    .filter(value => text(value.baseAsset, 'baseAsset') === underlying)
  if (mappings.length > 1) return invalid('optionContracts')
  const mapping = mappings[0]
  if (mapping === undefined) throw new CandleDataError('not-found', `期权标的 ${underlying} 不存在`)
  if (mapping.underlying !== `${underlying}USDT` || mapping.quoteAsset !== 'USDT' || mapping.settleAsset !== 'USDT') return invalid('underlying')
  const contracts: OptionMetadata[] = []
  const symbols = new Set<string>()
  for (const value of list(exchange.optionSymbols, 'optionSymbols')) {
    const entry = record(value, 'optionSymbols[]')
    if (text(entry.underlying, 'underlying') !== mapping.underlying) continue
    if (text(entry.status, 'status') !== 'TRADING') continue
    const expiryDate = timestamp(entry.expiryDate, 'expiryDate', false)
    if (expiryDate <= now) continue
    const option = optionMetadata(entry, underlying, expiryDate)
    if (symbols.has(option.symbol)) return invalid('duplicate-symbol')
    symbols.add(option.symbol)
    contracts.push(option)
  }
  return contracts
}

function selectedExpiry(contracts: readonly OptionMetadata[], expiryRank: number): number {
  const expiries = [...new Set(contracts.map(contract => contract.expiryDate))].sort((left, right) => left - right)
  const selected = expiries[expiryRank - 1]
  if (selected === undefined) throw new CandleDataError('not-found', '没有对应序号的未到期期权链')
  return selected
}

/**
 * 从已验证的交易合约选择未来第expiryRank个到期日，序号从1开始。
 * @param underlying - 首版支持的基础标的BTC或ETH。
 * @param expiryRank - 按到期时间升序排列的1基序号。
 * @param exchangeInfoRaw - 期权exchangeInfo外部JSON。
 * @param now - 用于排除已到期合约的Unix毫秒时间。
 * @returns 到期毫秒及openInterest查询使用的UTC yyMMdd；无对应期限时拒绝读取。
 */
export function selectOptionExpiry(
  underlying: string, expiryRank: number, exchangeInfoRaw: unknown, now: number,
): { readonly expiryDate: number; readonly expiration: string } {
  const expiryDate = selectedExpiry(metadata(underlyingAsset(underlying), exchangeInfoRaw, now), expiryRank)
  return { expiryDate, expiration: expiration(expiryDate) }
}

/**
 * 关联同一标的与到期日的真实持仓；仅合约完全缺失时保留null，显式零保留为零。
 * @param underlying - 首版支持的基础标的BTC或ETH。
 * @param expiryRank - 未来到期时间升序排列的1基序号。
 * @param exchangeInfoRaw - 完整期权元数据JSON。
 * @param openInterestRaw - 对应标的与UTC到期日的公开持仓JSON。
 * @param observedAt - 本次快照读取完成的Unix毫秒时间。
 * @returns 按行权价和方向排序的独立期权链，不将当前持仓扩展为历史值。
 */
export function parseOptionChain(
  underlying: string, expiryRank: number, exchangeInfoRaw: unknown, openInterestRaw: unknown, observedAt: number,
): MarketOptionChain {
  const asset = underlyingAsset(underlying)
  const all = metadata(asset, exchangeInfoRaw, observedAt)
  const expiryDate = selectedExpiry(all, expiryRank)
  const selected = all.filter(contract => contract.expiryDate === expiryDate)
  const accepted = new Set<string>(selected.map(contract => contract.symbol))
  const interests = new Map<string, number>()
  for (const value of list(openInterestRaw, 'openInterest')) {
    const entry = record(value, 'openInterest[]')
    const symbol = text(entry.symbol, 'openInterest.symbol')
    if (!accepted.has(symbol) || interests.has(symbol)) return invalid('openInterest.symbol')
    const amount = quantity(entry.sumOpenInterest, 'sumOpenInterest')
    quantity(entry.sumOpenInterestUsd, 'sumOpenInterestUsd')
    timestamp(entry.timestamp, 'timestamp', true)
    interests.set(symbol, amount)
  }
  const contracts = selected.map(contract => ({ ...contract, openInterest: interests.get(contract.symbol) ?? null }))
    .sort((left, right) => left.strike - right.strike || left.side.localeCompare(right.side))
  return { underlying: asset, quoteAsset: 'USDT', expiryDate, contracts, observedAt }
}
