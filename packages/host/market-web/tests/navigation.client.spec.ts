/** 页面地址保留筛选和分页，浏览器历史可以重放当前查询。 */
import { describe, expect, it } from 'vitest'
import { initialQuery, parseLocation, queryUrl, routeUrl } from '../src/web/navigation.ts'

describe('行情页面地址', () => {
  it('默认进入合约列表，并为服务端请求明确传递页码和排序', () => {
    expect(parseLocation('')).toEqual(initialQuery)
    expect(routeUrl(initialQuery)).toBe('#/contracts')
    expect(queryUrl(initialQuery)).toBe('api/market/contracts?view=contracts&page=1&pageSize=50&sort=symbol&order=asc')
  })
  it('榜单、分类、搜索和分页在地址往返后保持一致', () => {
    const query = { ...initialQuery, view: 'gainers' as const, product: 'coinm' as const, category: 'COIN',
      label: 'PoW & 大盘', contractType: 'PERPETUAL', marginAsset: 'BTC', search: 'BTC + USD', page: 3,
      pageSize: 20 as const, sort: 'change' as const, order: 'desc' as const }
    expect(parseLocation(routeUrl(query))).toEqual(query)
    expect(queryUrl(query)).toContain('search=BTC+%2B+USD')
    expect(parseLocation('#/losers').view).toBe('losers')
    expect(parseLocation('#/contracts?pageSize=100&sort=price&order=desc').pageSize).toBe(100)
    expect(parseLocation('#/contracts?sort=price').sort).toBe('price')
  })
  it.each(['#/missing', '#/contracts?page=0', '#/contracts?page=-1', '#/contracts?page=1.5',
    '#/contracts?page=Infinity', '#/contracts?page=9007199254740992', '#/contracts?pageSize=500&product=spot&sort=amount&order=bad'])
  ('非法地址值回到有效查询：%s', (hash) => {
    expect(parseLocation(hash)).toEqual(initialQuery)
  })
})
