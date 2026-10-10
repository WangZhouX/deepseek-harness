/** 地址是页面查询的唯一来源；Hash 路由支持静态部署及浏览器历史。 */
import type { MarketPageQuery } from '../protocol.ts'

/** 首次打开的合约列表查询。 */
export const initialQuery: MarketPageQuery = {
  view: 'contracts', page: 1, pageSize: 50, sort: 'symbol', order: 'asc',
  product: '', category: '', label: '', contractType: '', marginAsset: '', search: '',
}

/**
 * 将浏览器地址解析成有效页面查询，未知值回到对应初始值。
 * @param hash - 浏览器地址中的片段。
 * @returns 可交给行情 HTTP 接口的查询。
 */
export function parseLocation(hash: string): MarketPageQuery {
  const [path, query] = hash.replace(/^#\/?/, '').split('?')
  const params = new URLSearchParams(query)
  const page = Number(params.get('page') ?? 1)
  const pageSize = Number(params.get('pageSize') ?? 50)
  const product = params.get('product')
  const sort = params.get('sort')
  return {
    view: path === 'gainers' || path === 'losers' ? path : 'contracts',
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
    pageSize: pageSize === 20 || pageSize === 100 ? pageSize : 50,
    sort: sort === 'price' || sort === 'change' ? sort : 'symbol',
    order: params.get('order') === 'desc' ? 'desc' : 'asc',
    product: product === 'usdm' || product === 'coinm' ? product : '',
    category: params.get('category') ?? '', label: params.get('label') ?? '',
    contractType: params.get('contractType') ?? '', marginAsset: params.get('marginAsset') ?? '',
    search: params.get('search') ?? '',
  }
}

function parameters(query: MarketPageQuery): URLSearchParams {
  const params = new URLSearchParams()
  for (const key of ['page', 'pageSize', 'sort', 'order', 'product', 'category', 'label', 'contractType', 'marginAsset', 'search'] as const) {
    const value = query[key]
    if (value !== '') params.set(key, String(value))
  }
  return params
}

/**
 * 生成保留当前筛选的可分享页面地址。
 * @param query - 当前页面查询。
 * @returns 浏览器 Hash 地址。
 */
export function routeUrl(query: MarketPageQuery): string {
  const params = parameters(query)
  for (const key of ['page', 'pageSize', 'sort', 'order'] as const) {
    if (query[key] === initialQuery[key]) params.delete(key)
  }
  const suffix = params.toString()
  return `#/${query.view}${suffix === '' ? '' : `?${suffix}`}`
}

/**
 * 生成相对同源接口地址；每次只读取当前页。
 * @param query - 当前页面查询。
 * @returns 带服务端筛选、排序及分页参数的地址。
 */
export function queryUrl(query: MarketPageQuery): string {
  return `api/market/contracts?view=${query.view}&${parameters(query).toString()}`
}
