/** 免费公开数据进入浏览器时验证请求身份、时间、资产单位与原始编号。 */
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import type {
  AggregateTradeRequest, MarketAggregateTrade, MarketAggregateTradeId, MarketAggregateTrades, MarketAmount, MarketCandle,
  MarketDepthHistory, MarketDepthLevel, MarketDepthRequest, MarketDepthSnapshot, MarketDepthUpdateId,
  MarketOptionChain, MarketOptionContract, MarketOptionSymbol, MarketSpotCandles, OptionChainRequest, SpotCandleRequest,
} from '@deepseek-ai/dsh-host-market-binance'
import { text } from './locale.ts'

function invalid(): never { throw new Error(text.freeData.invalidResponse) }
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()
}
function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : invalid()
}
function positive(value: unknown): number { const parsed = number(value); return parsed > 0 ? parsed : invalid() }
function nonnegative(value: unknown): number { const parsed = number(value); return parsed >= 0 ? parsed : invalid() }
function integer(value: unknown, minimum = 0): number {
  const parsed = number(value)
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : invalid()
}
function timestamp(value: unknown): number {
  const parsed = integer(value)
  return Number.isFinite(new Date(parsed).getTime()) ? parsed : invalid()
}
function asset(value: unknown): string {
  return typeof value === 'string' && /^[A-Z0-9_]{1,80}$/.test(value) ? value : invalid()
}
function array<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  return Array.isArray(value) ? value.map((entry: unknown) => parse(entry)) : invalid()
}
interface Identity { readonly symbol: string; readonly baseAsset: string; readonly quoteAsset: string }
function identity(row: Record<string, unknown>, symbol: string): Identity {
  if (row.symbol !== symbol) return invalid()
  return { symbol, baseAsset: asset(row.baseAsset), quoteAsset: asset(row.quoteAsset) }
}
function levels(value: unknown, side: 'bids' | 'asks'): MarketDepthLevel[] {
  const result = array(value, (entry) => {
    const row = record(entry)
    return { price: positive(row.price), quantity: positive(row.quantity) }
  })
  let previous = side === 'bids' ? Infinity : -Infinity
  for (const row of result) {
    if (side === 'bids' ? row.price >= previous : row.price <= previous) return invalid()
    previous = row.price
  }
  return result
}
function snapshot(value: unknown, owner: Identity, startedAt: number, updatedAt: number): MarketDepthSnapshot {
  const row = record(value)
  if (row.product !== 'usdm' || row.symbol !== owner.symbol || row.baseAsset !== owner.baseAsset || row.quoteAsset !== owner.quoteAsset) return invalid()
  const observedAt = timestamp(row.observedAt)
  if (observedAt < startedAt || observedAt > updatedAt) return invalid()
  const bids = levels(row.bids, 'bids')
  const asks = levels(row.asks, 'asks')
  if (bids[0] !== undefined && asks[0] !== undefined && bids[0].price >= asks[0].price) return invalid()
  return { ...owner, product: 'usdm', observedAt, exchangeTime: row.exchangeTime === null ? null : timestamp(row.exchangeTime),
    updateId: brandNumber<MarketDepthUpdateId>(integer(row.updateId)), bids, asks }
}

/**
 * 验证盘口只包含同一完整合约，样本时刻及更新编号严格递增。
 * @param value - HTTP JSON。
 * @param request - 本次盘口请求。
 * @returns 已验证的本地采样历史。
 */
export function decodeDepthHistory(value: unknown, request: MarketDepthRequest): MarketDepthHistory {
  const row = record(value)
  if (row.product !== 'usdm' || request.product !== 'usdm') return invalid()
  const owner = identity(row, request.symbol)
  const startedAt = timestamp(row.startedAt)
  const updatedAt = timestamp(row.updatedAt)
  if (updatedAt < startedAt) return invalid()
  const snapshots = array(row.snapshots, entry => snapshot(entry, owner, startedAt, updatedAt))
  let previousTime = -1
  let previousId = -1
  for (const entry of snapshots) {
    if (entry.observedAt <= previousTime || entry.updateId <= previousId) return invalid()
    previousTime = entry.observedAt
    previousId = entry.updateId
  }
  return { ...owner, product: 'usdm', sampleIntervalMs: integer(row.sampleIntervalMs, 1), startedAt, updatedAt, snapshots }
}

/**
 * 验证单页聚合成交的编号、主动方向与本次请求范围。
 * @param value - HTTP JSON。
 * @param request - 时间区间或起始编号请求。
 * @returns 按编号升序且没有越界的聚合成交。
 */
export function decodeAggregateTrades(value: unknown, request: AggregateTradeRequest): MarketAggregateTrades {
  const row = record(value)
  if (row.product !== 'usdm' || request.product !== 'usdm') return invalid()
  const owner = identity(row, request.symbol)
  const trades = array(row.trades, (entry): MarketAggregateTrade => {
    const trade = record(entry)
    if (typeof trade.buyerMaker !== 'boolean') return invalid()
    return { id: brandNumber<MarketAggregateTradeId>(integer(trade.id)), price: positive(trade.price),
      quantity: positive(trade.quantity), time: timestamp(trade.time), buyerMaker: trade.buyerMaker }
  })
  if (trades.length > 1000) return invalid()
  let previousId = -1
  let previousTime = -1
  for (const entry of trades) {
    if (entry.id <= previousId || entry.time < previousTime
      || (request.fromId !== undefined && entry.id < request.fromId)
      || (request.startTime !== undefined && entry.time < request.startTime)
      || (request.endTime !== undefined && entry.time > request.endTime)) return invalid()
    previousId = entry.id
    previousTime = entry.time
  }
  return { ...owner, product: 'usdm', trades, updatedAt: timestamp(row.updatedAt) }
}

function amount(value: unknown, unit: string, kind: MarketAmount['kind']): MarketAmount {
  const row = record(value)
  if (row.unit !== unit || row.kind !== kind) return invalid()
  return { value: nonnegative(row.value), unit, kind }
}
function nullableAmount(value: unknown, unit: string, kind: MarketAmount['kind']): MarketAmount | null {
  return value === null ? null : amount(value, unit, kind)
}
function takerAmount(value: unknown, total: MarketAmount | null): MarketAmount | null {
  if (value === null || value === undefined) return null
  if (total === null) return invalid()
  const result = amount(value, total.unit, total.kind)
  return result.value <= total.value ? result : invalid()
}
function candle(value: unknown, owner: Identity): MarketCandle {
  const row = record(value)
  const openTime = timestamp(row.openTime)
  const closeTime = timestamp(row.closeTime)
  const open = positive(row.open)
  const high = positive(row.high)
  const low = positive(row.low)
  const close = positive(row.close)
  if (closeTime < openTime || low > Math.min(open, close) || high < Math.max(open, close)) return invalid()
  const volume = amount(row.volume, owner.baseAsset, 'base-asset')
  const quoteVolume = nullableAmount(row.quoteVolume, owner.quoteAsset, 'quote-asset')
  return { openTime, closeTime, open, high, low, close, volume, quoteVolume,
    baseVolume: nullableAmount(row.baseVolume, owner.baseAsset, 'base-asset'),
    takerBuyVolume: takerAmount(row.takerBuyVolume, volume), takerBuyQuoteVolume: takerAmount(row.takerBuyQuoteVolume, quoteVolume) }
}

/**
 * 验证现货单位、OHLC、时间顺序和历史请求上限。
 * @param value - HTTP JSON。
 * @param request - 完整现货代码及实际周期、页容量。
 * @returns 与合约身份分开的真实现货K线。
 */
export function decodeSpotCandles(value: unknown, request: SpotCandleRequest): MarketSpotCandles {
  const row = record(value)
  const owner = identity(row, request.symbol)
  const candles = array(row.candles, entry => candle(entry, owner))
  if (candles.length > request.limit) return invalid()
  let previous = -1
  for (const entry of candles) {
    if (entry.openTime <= previous || (request.endTime !== undefined && entry.openTime > request.endTime)) return invalid()
    previous = entry.openTime
  }
  return { ...owner, candles, updatedAt: timestamp(row.updatedAt) }
}

function expiration(expiryDate: number): string {
  const date = new Date(expiryDate)
  return `${String(date.getUTCFullYear()).slice(-2)}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
}
function option(value: unknown, request: OptionChainRequest, expiryDate: number): MarketOptionContract {
  const row = record(value)
  const symbol = row.symbol
  const match = typeof symbol === 'string' ? /^(BTC|ETH)-(\d{6})-(\d+(?:\.\d+)?)-(C|P)$/.exec(symbol) : null
  const strike = positive(row.strike)
  const side = row.side
  if ((side !== 'CALL' && side !== 'PUT') || row.unit !== 1 || row.expiryDate !== expiryDate
    || match === null || match[1] !== request.underlying || match[2] !== expiration(expiryDate)
    || Number(match[3]) !== strike || match[4] !== (side === 'CALL' ? 'C' : 'P')) return invalid()
  // 正则通过意味着symbol为字符串；直接使用完整匹配值携带已验证品牌。
  return { symbol: brandString<MarketOptionSymbol>(match[0]), strike, side, expiryDate, unit: 1,
    openInterest: row.openInterest === null ? null : nonnegative(row.openInterest) }
}

/**
 * 验证BTC/ETH单一期限期权链，缺失持仓与显式零分别保留。
 * @param value - HTTP JSON。
 * @param request - 标的与到期顺序请求。
 * @returns 到期身份、计价资产及合约单位均已确认的期权链。
 */
export function decodeOptionChain(value: unknown, request: OptionChainRequest): MarketOptionChain {
  const row = record(value)
  if (row.underlying !== request.underlying || row.quoteAsset !== 'USDT') return invalid()
  const expiryDate = timestamp(row.expiryDate)
  const observedAt = timestamp(row.observedAt)
  if (expiryDate <= observedAt) return invalid()
  const contracts = array(row.contracts, entry => option(entry, request, expiryDate))
  if (contracts.length === 0 || new Set(contracts.map(entry => entry.symbol)).size !== contracts.length) return invalid()
  return { underlying: request.underlying, quoteAsset: 'USDT', expiryDate, observedAt, contracts }
}
