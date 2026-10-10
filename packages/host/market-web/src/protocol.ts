/** 分页行情 HTTP 协议；contracts 只包含当前页，统计与筛选选项来自完整快照。 */
import type { MarketProduct, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'

/** 列表、正涨幅排行或负涨幅排行。 */
export type MarketPageView = 'contracts' | 'gainers' | 'losers'

/** 经过 HTTP 参数校验的行情查询；空字符串表示不限。 */
export interface MarketPageQuery {
  readonly view: MarketPageView
  readonly page: number
  readonly pageSize: 20 | 50 | 100
  readonly product: MarketProduct | ''
  readonly category: string
  readonly label: string
  readonly marginAsset: string
  readonly contractType: string
  readonly search: string
  readonly sort: 'symbol' | 'price' | 'change'
  readonly order: 'asc' | 'desc'
}

/** 一页行情及全市场概览；空结果的 totalPages 为 1。 */
export interface MarketPage extends MarketSnapshot {
  readonly view: MarketPageView
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
  readonly summary: {
    readonly total: number
    readonly up: number
    readonly down: number
  }
  readonly options: {
    readonly products: readonly MarketProduct[]
    readonly categories: readonly string[]
    readonly labels: readonly string[]
    readonly contractTypes: readonly string[]
    readonly marginAssets: readonly string[]
  }
}
