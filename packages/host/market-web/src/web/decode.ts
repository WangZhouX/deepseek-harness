/** HTTP JSON 进入页面前校验字段与单位，拒绝缺失或非有限数值。 */
import type { MarketAmount, MarketContract, MarketContractId, MarketProduct, MarketSnapshot, MarketSource, MarketTicker } from '@deepseek-ai/dsh-host-market-binance'
import type { MarketPage } from '../protocol.ts'

function invalid(): never { throw new Error('行情响应格式错误，请重试或检查行情服务。') }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function string(value: unknown): string { return typeof value === 'string' ? value : invalid() }
function nullableString(value: unknown): string | null { return value === null ? null : string(value) }
function number(value: unknown): number | null {
  return value === null ? null : typeof value === 'number' && Number.isFinite(value) ? value : invalid()
}
function product(value: unknown): MarketProduct { return value === 'usdm' || value === 'coinm' ? value : invalid() }
function array<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(parse) : invalid()
}
function amount(value: unknown): MarketAmount | null {
  if (value === null) return null
  const row = record(value)
  const parsed = number(row.value)
  if (parsed === null || (row.kind !== 'base-asset' && row.kind !== 'quote-asset' && row.kind !== 'contracts')) return invalid()
  return { value: parsed, unit: string(row.unit), kind: row.kind }
}
function ticker(value: unknown): MarketTicker | null {
  if (value === null) return null
  const row = record(value)
  return {
    lastPrice: number(row.lastPrice), priceChangePercent: number(row.priceChangePercent),
    highPrice: number(row.highPrice), lowPrice: number(row.lowPrice),
    volume: amount(row.volume), quoteVolume: amount(row.quoteVolume), baseVolume: amount(row.baseVolume), closeTime: number(row.closeTime),
  }
}
function contract(value: unknown): MarketContract {
  const row = record(value)
  return {
    id: string(row.id) as MarketContractId,
    product: product(row.product), symbol: string(row.symbol), pair: string(row.pair),
    baseAsset: string(row.baseAsset), quoteAsset: string(row.quoteAsset), marginAsset: string(row.marginAsset),
    contractType: string(row.contractType), category: nullableString(row.category),
    labels: array(row.labels, string), ticker: ticker(row.ticker),
  }
}
function source(value: unknown): MarketSource {
  const row = record(value)
  const status = row.status
  if (status !== 'disabled' && status !== 'loading' && status !== 'ready' && status !== 'stale' && status !== 'error') return invalid()
  return {
    product: product(row.product), name: string(row.name), status,
    lastSuccessfulAt: number(row.lastSuccessfulAt), error: nullableString(row.error),
  }
}

/**
 * 校验公开行情接口的 JSON；无效响应抛出中文错误。
 * @param value - HTTP 解析所得 JSON。
 * @returns 字段完整、数值有限的行情快照。
 */
export function decodeSnapshot(value: unknown): MarketSnapshot {
  const row = record(value)
  return { contracts: array(row.contracts, contract), sources: array(row.sources, source), updatedAt: number(row.updatedAt) }
}

function integer(value: unknown, minimum: number): number {
  const parsed = number(value)
  if (parsed === null || !Number.isSafeInteger(parsed) || parsed < minimum) return invalid()
  return parsed
}

/**
 * 校验当前页、全市场统计及筛选选项，拒绝相互矛盾的分页字段。
 * @param value - 分页 HTTP 接口的 JSON。
 * @returns 当前页完整行情及其查询元数据。
 */
export function decodeMarketPage(value: unknown): MarketPage {
  const row = record(value)
  const snapshot = decodeSnapshot(row)
  const view = row.view
  if (view !== 'contracts' && view !== 'gainers' && view !== 'losers') return invalid()
  const page = integer(row.page, 1)
  const pageSize = integer(row.pageSize, 1)
  if (pageSize !== 20 && pageSize !== 50 && pageSize !== 100) return invalid()
  const total = integer(row.total, 0)
  const totalPages = integer(row.totalPages, 1)
  if (totalPages !== Math.max(1, Math.ceil(total / pageSize)) || page > totalPages
    || snapshot.contracts.length !== Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize))) return invalid()
  const rawSummary = record(row.summary)
  const summary = {
    total: integer(rawSummary.total, 0), up: integer(rawSummary.up, 0), down: integer(rawSummary.down, 0),
  }
  if (summary.up + summary.down > summary.total || total > summary.total) return invalid()
  const options = record(row.options)
  return { ...snapshot, view, page, pageSize, total, totalPages, summary, options: {
    products: array(options.products, product), categories: array(options.categories, string),
    labels: array(options.labels, string), contractTypes: array(options.contractTypes, string),
    marginAssets: array(options.marginAssets, string),
  } }
}
