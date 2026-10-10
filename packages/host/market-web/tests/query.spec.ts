/** 全快照查询覆盖分页、稳定排序及严格参数校验，不向币安发起分页请求。 */
import { describe, expect, it } from 'vitest'
import type { MarketContract, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import { parseMarketPageQuery, queryMarketPage } from '../src/query.ts'

function contract(symbol: string, change: number | null, price: number | null = 1, fields: Partial<MarketContract> = {}): MarketContract {
  return {
    id: `usdm:${symbol}` as MarketContract['id'], product: 'usdm', symbol, pair: symbol, baseAsset: symbol,
    quoteAsset: 'USDT', marginAsset: 'USDT', category: 'COIN', labels: ['AI', 'L1'], contractType: 'PERPETUAL',
    ticker: { lastPrice: price, priceChangePercent: change, highPrice: null, lowPrice: null,
      volume: null, quoteVolume: null, baseVolume: null, closeTime: null },
    ...fields,
  }
}

function snapshot(contracts: readonly MarketContract[]): MarketSnapshot {
  return { contracts, updatedAt: 123, sources: [
    { product: 'usdm', name: 'USDⓈ-M', status: 'ready', lastSuccessfulAt: 123, error: null },
    { product: 'coinm', name: 'COIN-M', status: 'error', lastSuccessfulAt: null, error: '来源不可达。' },
  ] }
}

function query(raw = '') {
  return parseMarketPageQuery(new URLSearchParams(raw))
}

describe('行情查询参数', () => {
  it('只为未提供的参数设置默认值，保留未知分类与多字节搜索', () => {
    expect(query()).toEqual({ view: 'contracts', page: 1, pageSize: 50, product: '', category: '', label: '',
      marginAsset: '', contractType: '', search: '', sort: 'symbol', order: 'asc' })
    expect(query('view=losers&page=2&pageSize=100&product=coinm&category=新类别&label=未知标签&marginAsset=BTC&contractType=NEW&search=%20btc%20&sort=change&order=desc'))
      .toMatchObject({ view: 'losers', page: 2, pageSize: 100, product: 'coinm', category: '新类别', label: '未知标签',
        marginAsset: 'BTC', contractType: 'NEW', search: 'btc', sort: 'change', order: 'desc' })
    expect(query('product=usdm&pageSize=20&sort=price')).toMatchObject({ product: 'usdm', pageSize: 20, sort: 'price' })
    expect(query('view=gainers')).toMatchObject({ view: 'gainers' })
  })

  it.each([
    'unknown=1', 'page=1&page=2', 'product=spot', 'view=', 'view=unknown', 'sort=volume', 'order=up',
    'page=', 'page=0', 'page=-1', 'page=1.5', 'page=01', 'page=1e2', 'page=9007199254740992',
    'pageSize=', 'pageSize=10', 'pageSize=20.0', 'pageSize=200',
  ])('拒绝不支持、重复或非法参数：%s', (raw) => {
    expect(() => query(raw)).toThrow('行情查询参数')
  })
})

describe('完整快照派生分页', () => {
  it('全量排序后分页，超范围夹到末页，返回全快照统计与选项', () => {
    const rows = Array.from({ length: 123 }, (_, index) => contract(`C${String(122 - index).padStart(3, '0')}`, index - 60))
    const input = snapshot(rows)
    const first = queryMarketPage(input, query('pageSize=20'))
    expect(first.contracts.map(row => row.symbol)).toEqual(Array.from({ length: 20 }, (_, index) => `C${String(index).padStart(3, '0')}`))
    expect(first).toMatchObject({ view: 'contracts', page: 1, pageSize: 20, total: 123, totalPages: 7,
      summary: { total: 123, up: 62, down: 60 }, sources: input.sources, updatedAt: 123 })
    const last = queryMarketPage(input, query('page=100&pageSize=20'))
    expect(last.page).toBe(7)
    expect(last.contracts.map(row => row.symbol)).toEqual(['C120', 'C121', 'C122'])
    expect(queryMarketPage(input, query('page=2')).contracts).toHaveLength(50)
    expect(queryMarketPage(input, query('pageSize=100')).contracts).toHaveLength(100)
    expect(input.contracts[0]?.symbol).toBe('C122')
  })

  it('所有筛选按交集执行，选项与总市场统计不随筛选缩小', () => {
    const input = snapshot([
      contract('BTCUSDT', 1, 1, { pair: 'BTCUSDT', baseAsset: 'BTC' }),
      contract('BTCUSDC', 2, 1, { marginAsset: 'USDC', labels: ['AI', '未知标签'], contractType: 'NEW' }),
      contract('BTCUSD_PERP', -1, 1, { product: 'coinm', id: 'coinm:BTCUSD_PERP' as MarketContract['id'],
        marginAsset: 'BTC', category: '新类别', labels: ['未知标签'], contractType: 'CURRENT_QUARTER' }),
      contract('UNCLASSIFIED', null, null, { category: null, ticker: null }),
    ])
    const filtered = queryMarketPage(input, query('product=usdm&category=COIN&label=未知标签&marginAsset=USDC&contractType=NEW&search=btcusdc'))
    expect(filtered.contracts.map(row => row.symbol)).toEqual(['BTCUSDC'])
    expect(filtered.total).toBe(1)
    expect(filtered.summary).toEqual({ total: 4, up: 2, down: 1 })
    expect(filtered.options).toEqual({ products: ['coinm', 'usdm'], categories: ['COIN', '新类别'],
      labels: ['AI', 'L1', '未知标签'], contractTypes: ['CURRENT_QUARTER', 'NEW', 'PERPETUAL'], marginAssets: ['BTC', 'USDC', 'USDT'] })
    expect(queryMarketPage(input, query('product=coinm')).contracts.map(row => row.symbol)).toEqual(['BTCUSD_PERP'])
    expect(queryMarketPage(input, query('category=新类别')).contracts.map(row => row.symbol)).toEqual(['BTCUSD_PERP'])
    expect(queryMarketPage(input, query('label=missing')).total).toBe(0)
    expect(queryMarketPage(input, query('marginAsset=missing')).total).toBe(0)
    expect(queryMarketPage(input, query('contractType=missing')).total).toBe(0)
    expect(queryMarketPage(input, query('search=missing'))).toMatchObject({ page: 1, total: 0, totalPages: 1, contracts: [] })
    expect(queryMarketPage(input, query('search=btc'))).toMatchObject({ total: 3 })
    const aliases = snapshot([contract('ONE', 1, 1, { pair: 'BTC-PERP', baseAsset: 'ETH' })])
    expect(queryMarketPage(aliases, query('search=btc')).total).toBe(1)
    expect(queryMarketPage(aliases, query('search=eth')).total).toBe(1)
  })

  it('数值排序始终把缺失报价放在末尾，同值按完整id保持稳定', () => {
    const rows = [contract('A', 1, 2), contract('B', -2, 1), contract('C', null, null), contract('D', 0, 1),
      contract('E', null, null, { ticker: null }),
      contract('A', 1, 2, { product: 'coinm', id: 'coinm:A' as MarketContract['id'] })]
    const input = snapshot(rows)
    expect(queryMarketPage(input, query('sort=price')).contracts.map(row => row.id)).toEqual(['usdm:B', 'usdm:D', 'coinm:A', 'usdm:A', 'usdm:C', 'usdm:E'])
    expect(queryMarketPage(input, query('sort=price&order=desc')).contracts.map(row => row.id)).toEqual(['coinm:A', 'usdm:A', 'usdm:B', 'usdm:D', 'usdm:C', 'usdm:E'])
    expect(queryMarketPage(input, query('sort=change')).contracts.map(row => row.symbol)).toEqual(['B', 'D', 'A', 'A', 'C', 'E'])
    expect(queryMarketPage(input, query('sort=change&order=desc')).contracts.map(row => row.symbol)).toEqual(['A', 'A', 'D', 'B', 'C', 'E'])
    expect(queryMarketPage(input, query('order=desc')).contracts.map(row => row.id)).toEqual(['usdm:E', 'usdm:D', 'usdm:C', 'usdm:B', 'coinm:A', 'usdm:A'])
    expect(queryMarketPage(input, query()).contracts.map(row => row.id)).toEqual(['coinm:A', 'usdm:A', 'usdm:B', 'usdm:C', 'usdm:D', 'usdm:E'])
  })

  it('涨跌榜排除零和空值，在全量筛选后按涨跌排序并分页', () => {
    const input = snapshot([
      ...Array.from({ length: 25 }, (_, index) => contract(`UP${String(index)}`, index + 1)),
      ...Array.from({ length: 25 }, (_, index) => contract(`DOWN${String(index)}`, -index - 1)),
      contract('ZERO', 0), contract('MISSING', null), contract('NONE', 1, 1, { ticker: null }),
    ])
    const gainers = queryMarketPage(input, query('view=gainers&pageSize=20&page=2&sort=symbol&order=asc'))
    expect(gainers).toMatchObject({ view: 'gainers', total: 25, totalPages: 2, page: 2 })
    expect(gainers.contracts.map(row => row.symbol)).toEqual(['UP4', 'UP3', 'UP2', 'UP1', 'UP0'])
    const losers = queryMarketPage(input, query('view=losers&pageSize=20&sort=price&order=desc'))
    expect(losers.total).toBe(25)
    expect(losers.contracts[0]?.symbol).toBe('DOWN24')
    expect(losers.contracts.at(-1)?.symbol).toBe('DOWN5')
    expect(queryMarketPage(input, query('view=losers&search=UP'))).toMatchObject({ total: 0, totalPages: 1, page: 1, contracts: [] })
    expect(queryMarketPage(snapshot([]), query('page=99'))).toMatchObject({ total: 0, totalPages: 1, page: 1, contracts: [] })
  })
})
