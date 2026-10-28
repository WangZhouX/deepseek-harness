/** 合约详情地址保持完整市场身份，并限制已知的行情或模拟栏目。 */
import { describe, expect, it } from 'vitest'
import { detailUrl, parseDetailRoute } from '../src/web/detail-navigation.ts'

describe('K线详情地址', () => {
  it('产品、完整合约、周期与带筛选的列表地址能够往返', () => {
    const route = { product: 'coinm' as const, symbol: 'BTCUSD_261225', interval: '1M' as const,
      returnTo: '#/losers?page=3&pageSize=20&product=coinm&label=PoW' }
    expect(parseDetailRoute(detailUrl(route))).toEqual(route)
    expect(parseDetailRoute('#/contract/usdm/BTCUSDT')).toEqual({ product: 'usdm', symbol: 'BTCUSDT', interval: '15m', returnTo: '#/contracts' })
  })
  it.each(['', '#/contracts', '#/contract/spot/BTCUSDT', '#/contract/usdm/btcusdt', '#/contract/usdm/',
    '#/contract/usdm/BTCUSDT/extra', '#/contract/usdm/%ZZ', '#/contract/usdm/BTC%2FUSDT'])
  ('拒绝不完整或非法合约地址：%s', (hash) => { expect(parseDetailRoute(hash)).toBeNull() })
  it.each(['https://example.com', '#/contract/coinm/BTCUSD_PERP', '#/contracts-other', '//example.com'])
  ('返回地址不能离开本应用列表：%s', (returnTo) => {
    expect(parseDetailRoute('#/contract/usdm/BTCUSDT?interval=invalid&return=' + encodeURIComponent(returnTo)))
      .toMatchObject({ interval: '15m', returnTo: '#/contracts' })
  })
  it('支持全部周期，返回地址由现有列表规则规范化', () => {
    for (const interval of ['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']) {
      expect(parseDetailRoute('#/contract/usdm/BTCUSDT?interval=' + interval)?.interval).toBe(interval)
    }
    expect(parseDetailRoute('#/contract/usdm/BTCUSDT?return=' + encodeURIComponent('#/gainers?page=0&product=coinm&ignored=x'))?.returnTo)
      .toBe('#/gainers?product=coinm')
  })
  it('从模拟栏目查看行情后返回原栏目，丢弃未知查询', () => {
    for (const view of ['overview', 'decisions', 'positions', 'orders', 'trades', 'ledger', 'statistics', 'risk', 'settings']) {
      const route = { product: 'usdm' as const, symbol: 'BTCUSDT', interval: '15m' as const, returnTo: '#/paper/' + view }
      expect(parseDetailRoute(detailUrl(route))).toEqual(route)
    }
    expect(parseDetailRoute('#/contract/usdm/BTCUSDT?return=' + encodeURIComponent('#/paper/positions?ignored=x'))?.returnTo).toBe('#/paper/positions')
    expect(parseDetailRoute('#/contract/usdm/BTCUSDT?return=' + encodeURIComponent('#/paper/unknown'))?.returnTo).toBe('#/contracts')
  })
  it.each(['decisions', 'positions', 'orders', 'trades'])('成员%s查看K线后，解析返回地址仍保留精确成员范围', (view) => {
    const returnTo = '#/paper/' + view + '?actorId=' + encodeURIComponent('agent:同名/&?=+')
    const route = { product: 'usdm' as const, symbol: 'SOLUSDT', interval: '15m' as const, returnTo }
    expect(parseDetailRoute(detailUrl(route))).toEqual(route)
    expect(parseDetailRoute(detailUrl({ ...route, returnTo: returnTo + '&from=market' }))?.returnTo).toBe(returnTo)
  })
})
