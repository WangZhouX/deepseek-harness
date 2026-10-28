/** 模拟交易栏目地址可分享并通过刷新和历史恢复。 */
import { describe, expect, it } from 'vitest'
import { paperUrl, paperViews, parsePaperRoute } from '../src/web/paper-navigation.ts'

describe('模拟交易栏目地址', () => {
  it('每个栏目地址往返保持身份，查询参数不改变栏目', () => {
    expect(paperViews).toEqual(['overview', 'decisions', 'positions', 'orders', 'trades', 'ledger', 'statistics', 'risk', 'settings'])
    for (const view of paperViews) {
      expect(paperUrl(view)).toBe('#/paper/' + view)
      expect(parsePaperRoute(paperUrl(view))).toBe(view)
      expect(parsePaperRoute(paperUrl(view) + '?from=market')).toBe(view)
    }
  })
  it.each(['#/paper', '#/paper/', '#/paper?from=market', '#/paper/?from=market'])('模块根地址打开账户总览：%s', (hash) => {
    expect(parsePaperRoute(hash)).toBe('overview')
  })
  it.each(['', '#/contracts', '#/gainers', '#/contract/usdm/BTCUSDT', '#/paper/missing', '#/paper/positions/extra', '#/paper/positions/', '#/paperish'])
  ('其他页面或未知栏目不能成为模拟交易栏目：%s', (hash) => {
    expect(parsePaperRoute(hash)).toBeNull()
  })
})
