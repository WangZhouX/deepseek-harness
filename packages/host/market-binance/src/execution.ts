/** 执行报价独立采集公开美元本位元数据、普通盘口与标记价格。 */
import { CandleDataError } from './candles.ts'
import type { ExecutionQuote, ExecutionQuoteLevel, ExecutionQuoteRequest, ExecutionQuoteRules } from './execution-types.ts'

function invalid(field: string): never {
  throw new CandleDataError('unavailable', `执行报价响应字段 ${field} 无效`)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(field)
  return value as Record<string, unknown>
}

function array(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) invalid(field)
  return value
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) invalid(field)
  return value
}

function decimal(value: unknown, field: string, positive: boolean): string {
  if (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(value)) invalid(field)
  if (positive && !/[1-9]/.test(value)) invalid(field)
  return value
}

function canonical(value: string): string {
  return value.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

function compare(left: string, right: string): number {
  const [leftWhole, leftFraction = ''] = canonical(left).split('.') as [string, string?]
  const [rightWhole, rightFraction = ''] = canonical(right).split('.') as [string, string?]
  if (leftWhole.length !== rightWhole.length) return leftWhole.length - rightWhole.length
  if (leftWhole !== rightWhole) return leftWhole < rightWhole ? -1 : 1
  const length = Math.max(leftFraction.length, rightFraction.length)
  const first = leftFraction.padEnd(length, '0')
  const second = rightFraction.padEnd(length, '0')
  return first === second ? 0 : first < second ? -1 : 1
}

function time(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(field)
  return value
}

function filter(filters: readonly unknown[], filterType: string): Record<string, unknown> {
  const matches = filters.map(value => record(value, 'filters[]')).filter(entry => text(entry.filterType, 'filterType') === filterType)
  if (matches.length !== 1) invalid(filterType)
  return matches[0] as Record<string, unknown>
}

function range(
  entry: Record<string, unknown>, minimum: string, maximum: string, step: string, market: boolean,
): readonly [string, string, string] {
  const min = decimal(entry[minimum], minimum, false)
  const max = decimal(entry[maximum], maximum, false)
  const increment = decimal(entry[step], step, !market)
  if (compare(min, max) > 0 && (!market || canonical(max) !== '0')) invalid(`${minimum}/${maximum}`)
  return [min, max, increment]
}

function rules(value: unknown): ExecutionQuoteRules {
  const filters = array(value, 'filters')
  const [minPrice, maxPrice, priceTick] = range(filter(filters, 'PRICE_FILTER'), 'minPrice', 'maxPrice', 'tickSize', false)
  const [minQuantity, maxQuantity, quantityStep] = range(filter(filters, 'LOT_SIZE'), 'minQty', 'maxQty', 'stepSize', false)
  const [marketMinQuantity, marketMaxQuantity, marketQuantityStep] = range(
    filter(filters, 'MARKET_LOT_SIZE'), 'minQty', 'maxQty', 'stepSize', true,
  )
  const minNotional = decimal(filter(filters, 'MIN_NOTIONAL').notional, 'notional', false)
  return { priceTick, minPrice, maxPrice, quantityStep, minQuantity, maxQuantity,
    marketQuantityStep, marketMinQuantity, marketMaxQuantity, minNotional }
}

function levels(value: unknown, side: 'bids' | 'asks'): ExecutionQuoteLevel[] {
  const entries = array(value, side)
  if (entries.length === 0) invalid(side)
  const prices = new Set<string>()
  return entries.map((entry) => {
    const tuple = array(entry, `${side}[]`)
    if (tuple.length !== 2) invalid(`${side}[]`)
    const price = decimal(tuple[0], `${side}[].price`, true)
    const quantity = decimal(tuple[1], `${side}[].quantity`, false)
    const key = canonical(price)
    if (prices.has(key)) invalid(`${side}[].price`)
    prices.add(key)
    return { price, quantity }
  }).sort((left, right) => side === 'bids' ? compare(right.price, left.price) : compare(left.price, right.price))
}

/**
 * 解析一组完整执行报价，保持所有十进制文本。
 * @param symbol - 请求的完整美元本位代码。
 * @param exchangeInfo - 公开合约元数据。
 * @param depth - 普通盘口响应。
 * @param premiumIndex - 标记价响应。
 * @param observedAt - 三个响应完成后的本地Unix毫秒。
 * @returns 可供本地模拟成交使用的完整报价。
 */
export function parseExecutionQuote(
  symbol: string, exchangeInfo: unknown, depth: unknown, premiumIndex: unknown, observedAt: number,
): ExecutionQuote {
  const exchange = record(exchangeInfo, 'exchangeInfo')
  const matches = array(exchange.symbols, 'symbols').map(value => record(value, 'symbols[]'))
    .filter(entry => text(entry.symbol, 'symbol') === symbol)
  if (matches.length > 1) invalid('symbol')
  const contract = matches[0]
  if (contract === undefined || text(contract.status, 'status') !== 'TRADING') {
    throw new CandleDataError('not-found', `美元本位合约 ${symbol} 不存在或未交易`)
  }
  const book = record(depth, 'depth')
  if (book.T !== undefined) time(book.T, 'depth.T')
  const mark = record(premiumIndex, 'premiumIndex')
  if (mark.symbol !== symbol) invalid('premiumIndex.symbol')
  const bids = levels(book.bids, 'bids')
  const asks = levels(book.asks, 'asks')
  // 非空校验已完成，首档始终存在。
  if (compare((bids[0] as ExecutionQuoteLevel).price, (asks[0] as ExecutionQuoteLevel).price) >= 0) invalid('spread')
  return {
    symbol, baseAsset: text(contract.baseAsset, 'baseAsset'), quoteAsset: text(contract.quoteAsset, 'quoteAsset'),
    marginAsset: text(contract.marginAsset, 'marginAsset'), contractType: text(contract.contractType, 'contractType'), status: 'TRADING',
    observedAt: time(observedAt, 'observedAt'), exchangeTime: time(mark.time, 'premiumIndex.time'),
    markPrice: decimal(mark.markPrice, 'markPrice', true), bids, asks, rules: rules(contract.filters),
  }
}

/** 复用行情服务完整响应超时与生命周期取消的公开JSON读取。 */
export type ExecutionJsonReader = (path: string, query: URLSearchParams, signal: AbortSignal) => Promise<unknown>

/** 每次读取都独立采集，不缓存可成交盘口。 */
export class ExecutionReader {
  /**
   * 创建美元本位执行报价读取器。
   * @param readJson - 只进行公开GET的完整响应读取。
   */
  constructor(private readonly readJson: ExecutionJsonReader) {}

  /**
   * 等待三个公开响应全部收尾后返回已验证报价。
   * @param request - 完整合约代码。
   * @param signal - 本消费者与插件生命周期合并后的取消信号。
   * @returns 未缓存的完整执行报价。
   */
  async read(request: ExecutionQuoteRequest, signal: AbortSignal): Promise<ExecutionQuote> {
    signal.throwIfAborted()
    const results = await Promise.allSettled([
      this.readJson('/fapi/v1/exchangeInfo', new URLSearchParams(), signal),
      this.readJson('/fapi/v1/depth', new URLSearchParams({ symbol: request.symbol, limit: '100' }), signal),
      this.readJson('/fapi/v1/premiumIndex', new URLSearchParams({ symbol: request.symbol }), signal),
    ])
    signal.throwIfAborted()
    const [exchange, depth, premium] = results
    if (exchange.status === 'rejected') throw exchange.reason
    if (depth.status === 'rejected') throw depth.reason
    if (premium.status === 'rejected') throw premium.reason
    return parseExecutionQuote(request.symbol, exchange.value, depth.value, premium.value, Date.now())
  }
}
