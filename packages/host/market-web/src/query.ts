/** Host 侧完整行情查询；共享缓存只读取一次，筛选与排序完成后裁切当前页。 */
import type { MarketContract, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import type { MarketPage, MarketPageQuery } from './protocol.ts'

const parameters = new Set(['view', 'page', 'pageSize', 'product', 'category', 'label', 'marginAsset', 'contractType', 'search', 'sort', 'order'])

function choice<const T extends readonly string[]>(params: URLSearchParams, name: string, values: T, fallback: T[number]): T[number] {
  const value = params.get(name) ?? fallback
  if (!values.includes(value)) throw new Error(`行情查询参数 ${name} 无效。`)
  return value
}

function currentPage(params: URLSearchParams): number {
  const raw = params.get('page') ?? '1'
  const value = Number(raw)
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value)) throw new Error('行情查询参数 page 必须为正整数。')
  return value
}

function unique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].sort()
}

function compareContracts(left: MarketContract, right: MarketContract, query: MarketPageQuery): number {
  const id = left.id.localeCompare(right.id, 'en')
  const sort = query.view === 'contracts' ? query.sort : 'change'
  const order = query.view === 'gainers' ? 'desc' : query.view === 'losers' ? 'asc' : query.order
  const direction = order === 'asc' ? 1 : -1
  if (sort === 'symbol') return left.symbol.localeCompare(right.symbol, 'en') * direction || id
  const leftValue = (sort === 'price' ? left.ticker?.lastPrice : left.ticker?.priceChangePercent) ?? null
  const rightValue = (sort === 'price' ? right.ticker?.lastPrice : right.ticker?.priceChangePercent) ?? null
  if (leftValue === null) return rightValue === null ? id : 1
  if (rightValue === null) return -1
  return (leftValue - rightValue) * direction || id
}

/**
 * 校验查询字符串，拒绝不支持、重复或非法参数。
 * @param params - HTTP 请求 URL 的查询参数。
 * @returns 完整的已校验查询。
 * @throws 参数未知、重复或无效时抛出 Error。
 */
export function parseMarketPageQuery(params: URLSearchParams): MarketPageQuery {
  for (const name of params.keys()) {
    if (!parameters.has(name)) throw new Error(`行情查询参数不支持：${name}。`)
    if (params.getAll(name).length > 1) throw new Error(`行情查询参数不能重复：${name}。`)
  }
  const size = choice(params, 'pageSize', ['20', '50', '100'], '50')
  return {
    view: choice(params, 'view', ['contracts', 'gainers', 'losers'], 'contracts'),
    page: currentPage(params), pageSize: size === '20' ? 20 : size === '50' ? 50 : 100,
    product: choice(params, 'product', ['', 'usdm', 'coinm'], ''),
    category: params.get('category') ?? '', label: params.get('label') ?? '', marginAsset: params.get('marginAsset') ?? '',
    contractType: params.get('contractType') ?? '', search: (params.get('search') ?? '').trim(),
    sort: choice(params, 'sort', ['symbol', 'price', 'change'], 'symbol'), order: choice(params, 'order', ['asc', 'desc'], 'asc'),
  }
}

/**
 * 从完整快照筛选、稳定排序并分页，概览及选项始终来自完整快照。
 * @param snapshot - 共享行情服务发布的快照。
 * @param query - 已校验的查询参数。
 * @returns 当前页、全量来源状态及完整市场统计；空结果仍有一页。
 */
export function queryMarketPage(snapshot: MarketSnapshot, query: MarketPageQuery): MarketPage {
  const search = query.search.toLocaleUpperCase()
  const rows = snapshot.contracts.filter((row) => {
    const change = row.ticker?.priceChangePercent ?? null
    return (query.product === '' || row.product === query.product)
      && (query.category === '' || row.category === query.category)
      && (query.label === '' || row.labels.includes(query.label))
      && (query.marginAsset === '' || row.marginAsset === query.marginAsset)
      && (query.contractType === '' || row.contractType === query.contractType)
      && (search === '' || [row.symbol, row.pair, row.baseAsset].some(value => value.toLocaleUpperCase().includes(search)))
      && (query.view === 'contracts' || (change !== null && (query.view === 'gainers' ? change > 0 : change < 0)))
  }).sort((left, right) => compareContracts(left, right, query))
  const totalPages = Math.max(1, Math.ceil(rows.length / query.pageSize))
  const page = Math.min(query.page, totalPages)
  return {
    contracts: rows.slice((page - 1) * query.pageSize, page * query.pageSize), sources: snapshot.sources, updatedAt: snapshot.updatedAt,
    view: query.view, page, pageSize: query.pageSize, total: rows.length, totalPages,
    summary: {
      total: snapshot.contracts.length,
      up: snapshot.contracts.filter(row => (row.ticker?.priceChangePercent ?? 0) > 0).length,
      down: snapshot.contracts.filter(row => (row.ticker?.priceChangePercent ?? 0) < 0).length,
    },
    options: {
      products: unique([...snapshot.sources.map(source => source.product), ...snapshot.contracts.map(row => row.product)]),
      categories: unique(snapshot.contracts.flatMap(row => row.category === null ? [] : [row.category])),
      labels: unique(snapshot.contracts.flatMap(row => [...row.labels])),
      contractTypes: unique(snapshot.contracts.map(row => row.contractType)),
      marginAssets: unique(snapshot.contracts.map(row => row.marginAsset)),
    },
  }
}
