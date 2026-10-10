/** 合约筛选、排名与保留单位的数值显示；不合并完整合约身份。 */
import type { MarketAmount, MarketContract, MarketProduct, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'

/** 页面筛选条件；空字符串表示不限。 */
export interface MarketFilters {
  readonly product: MarketProduct | ''
  readonly category: string
  readonly label: string
  readonly marginAsset: string
  readonly contractType: string
  readonly search: string
}

/** 页面首次展示全部已启用市场。 */
export const initialFilters: MarketFilters = { product: '', category: '', label: '', marginAsset: '', contractType: '', search: '' }

/** 当前筛选结果及其正负涨跌榜。 */
export interface MarketView {
  readonly contracts: readonly MarketContract[]
  readonly gainers: readonly MarketContract[]
  readonly losers: readonly MarketContract[]
}

/**
 * 按当前筛选计算合约表及各十条的滚动 24 小时涨跌榜。
 * @param snapshot - 服务发布的快照。
 * @param filters - 全部条件按交集执行。
 * @returns 保留完整合约的列表和正负分开的数值排行。
 */
export function deriveMarket(snapshot: MarketSnapshot, filters: MarketFilters): MarketView {
  const search = filters.search.trim().toLocaleUpperCase()
  const contracts = snapshot.contracts.filter(row =>
    (filters.product === '' || row.product === filters.product)
    && (filters.category === '' || row.category === filters.category)
    && (filters.label === '' || row.labels.includes(filters.label))
    && (filters.marginAsset === '' || row.marginAsset === filters.marginAsset)
    && (filters.contractType === '' || row.contractType === filters.contractType)
    && (search === '' || [row.symbol, row.pair, row.baseAsset].some(value => value.toLocaleUpperCase().includes(search))))
  const ranked = contracts.flatMap((row) => {
    const change = row.ticker?.priceChangePercent
    return change === undefined || change === null ? [] : [{ row, change }]
  })
  const gainers = ranked.filter(entry => entry.change > 0)
    .sort((left, right) => right.change - left.change).slice(0, 10).map(entry => entry.row)
  const losers = ranked.filter(entry => entry.change < 0)
    .sort((left, right) => left.change - right.change).slice(0, 10).map(entry => entry.row)
  return { contracts, gainers, losers }
}

/**
 * 显示成交量的原始单位；空值显示破折号。
 * @param amount - 带单位和计量类型的成交量。
 * @returns 中文界面使用的数量及单位。
 */
export function formatAmount(amount: MarketAmount | null): string {
  if (amount === null) return '—'
  const quantity = amount.value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 })
  return `${quantity} ${amount.kind === 'contracts' ? '张' : amount.unit}`
}
