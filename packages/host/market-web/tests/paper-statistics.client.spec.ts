// @vitest-environment jsdom
/** 累计统计展示、净值坐标、区间裁剪与挂载生命周期。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaperAccount, PaperSnapshot, PaperStatistics } from '../src/web/paper-types.ts'
import { mountPaperStatistics } from '../src/web/paper-statistics.ts'

const day = 24 * 60 * 60 * 1000
const now = Date.UTC(2026, 8, 30, 12)
const account: PaperAccount = {
  name: '测试账户', asset: 'USDT', initialCapital: 1000, balance: 1100, equity: 1120,
  available: 900, margin: 200, frozen: 0, unrealizedPnl: 20, realizedPnl: 100, fees: 4, funding: -1,
}
const statistics: PaperStatistics = {
  netPnl: 115, returnPercent: 11.5, maxDrawdownPercent: 3.25, winRatePercent: 60,
  closedTrades: 5, profitFactor: 1.75,
  contracts: [{ symbol: 'BTCUSDT', pnl: 130, trades: 3 }, { symbol: 'ETHUSDT', pnl: -15, trades: 2 }],
}

function snapshot(overrides: Partial<PaperSnapshot> = {}): PaperSnapshot {
  return { meta: null, account, statistics, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [],
    equity: [], ...overrides }
}

let disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers) dispose()
  disposers = []
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(data = snapshot()): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  disposers.push(mountPaperStatistics(root, data, now).dispose)
  return root
}

function selectRange(root: HTMLElement, range: string): void {
  root.querySelector<HTMLButtonElement>(`[data-paper-range="${range}"]`)!.click()
}

function points(root: HTMLElement): string | null | undefined {
  return root.querySelector('polyline')?.getAttribute('points')
}

function observationCount(root: HTMLElement): number {
  return Number(root.querySelector('svg')?.getAttribute('data-paper-observations'))
}

describe('模拟交易累计统计', () => {
  it('保留提供的六项累计指标、百分比和结算币，合约逐行显示盈亏方向', () => {
    const root = mount()
    expect([...root.querySelectorAll('.paper-statistics-kpis dt')].map(node => node.textContent))
      .toEqual(['累计净收益', '累计收益率', '累计最大回撤', '累计胜率', '累计平仓次数', '累计盈亏比'])
    expect([...root.querySelectorAll('.paper-statistics-kpis dd')].map(node => node.textContent))
      .toEqual(['115.00 USDT', '11.50%', '3.25%', '60.00%', '5 次', '1.75'])
    expect(root.querySelector('.paper-contracts-panel h2')?.textContent).toBe('合约表现 · 累计')
    const rows = [...root.querySelectorAll('.paper-contracts-table tbody tr')]
    expect(rows.map(row => [...row.children].map(cell => cell.textContent))).toEqual([
      ['BTCUSDT', '130.00 USDT', '3 次'], ['ETHUSDT', '-15.00 USDT', '2 次'],
    ])
    expect(rows[0]?.querySelector('.paper-positive')?.textContent).toBe('130.00 USDT')
    expect(rows[1]?.querySelector('.paper-negative')?.textContent).toBe('-15.00 USDT')
  })

  it('空账户保留待统计与创建入口，不把缺失值显示为零', () => {
    const root = mount(snapshot({ account: null, statistics: null }))
    expect([...root.querySelectorAll('.paper-statistics-kpis dd')].map(node => node.textContent)).toEqual(Array.from({ length: 6 }, () => '待统计'))
    expect(root.textContent).toContain('模拟账户尚未创建')
    expect(root.querySelector('a[href="#/paper/settings"]')?.textContent).toBe('配置模拟账户')
    expect(root.querySelector('svg')).toBeNull()
    expect(root.querySelectorAll('[data-paper-range]')).toHaveLength(0)
    expect(root.textContent).not.toMatch(/0 USDT|0%|NaN|Infinity/)
  })

  it('有账户但缺统计或净值观测时使用各自空状态', () => {
    const root = mount(snapshot({ statistics: null }))
    expect(root.textContent).toContain('暂无统计数据')
    expect(root.textContent).toContain('暂无净值数据')
    expect(root.textContent).toContain('暂无合约表现')
    expect(root.querySelectorAll('[data-paper-range]')).toHaveLength(3)
    expect(root.querySelector('svg')).toBeNull()
  })

  it('真实零值及负值使用正确格式，空盈亏比保留占位符', () => {
    const root = mount(snapshot({ statistics: { ...statistics, netPnl: -1.25, returnPercent: -0.125,
      maxDrawdownPercent: 0, winRatePercent: 0, closedTrades: 0, profitFactor: null,
      contracts: [{ symbol: 'ZEROUSDT', pnl: 0, trades: 0 }] } }))
    expect([...root.querySelectorAll('.paper-statistics-kpis dd')].map(node => node.textContent))
      .toEqual(['-1.25 USDT', '-0.13%', '0.00%', '0.00%', '0 次', '—'])
    expect(root.querySelector('.paper-statistics-kpis dd')?.className).toContain('paper-negative')
    expect(root.querySelector('.paper-contracts-table .paper-neutral')?.textContent).toBe('0.00 USDT')
    expect(root.innerHTML).not.toMatch(/NaN|Infinity/)
  })

  it('快照文本按纯文本展示，结算币按账户保留', () => {
    const root = mount(snapshot({ account: { ...account, asset: '<USDC>' }, statistics: { ...statistics,
      contracts: [{ symbol: '<img src=x onerror=alert(1)>', pnl: 1, trades: 2 }] } }))
    expect(root.querySelectorAll('img')).toHaveLength(0)
    expect(root.querySelector('.paper-contracts-table tbody')?.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(root.querySelector('.paper-statistics-kpis dd')?.textContent).toBe('115.00 <USDC>')
  })

  it('累计盈亏比为零时保留零值，无合约分布时显示空表格', () => {
    const root = mount(snapshot({ statistics: { ...statistics, profitFactor: 0, contracts: [] } }))
    expect([...root.querySelectorAll('.paper-statistics-kpis dd')].at(-1)?.textContent).toBe('0.00')
    expect(root.querySelector('.paper-contracts-table tbody')?.textContent).toBe('暂无合约表现')
    expect(root.querySelector('.paper-contracts-table td')?.getAttribute('colspan')).toBe('3')
  })

  it('保存累计指标与合约表现的用户可见结构快照', () => {
    const root = mount(snapshot({ equity: [{ time: now - day, value: 1000 }, { time: now, value: 1120 }] }))
    expect(root.innerHTML.replace(/\s+/g, ' ').trim()).toMatchSnapshot()
  })
})

describe('净值SVG观测与范围', () => {
  it('收到后续快照时保留所选区间、按钮节点与焦点，刷新指标和曲线', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const initial = snapshot({ equity: [{ time: now - day, value: 1000 }, { time: now, value: 1120 }] })
    const mounted = mountPaperStatistics(root, initial, now)
    try {
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-paper-range]')]
      const selected = buttons[1]!
      selected.click()
      selected.focus()
      const nextNow = now + 8 * day
      const data = await Promise.resolve(snapshot({
        account: { ...account, asset: 'USDC' },
        statistics: { ...statistics, netPnl: -25, contracts: [{ symbol: 'SOLUSDC', pnl: -25, trades: 1 }] },
        equity: [{ time: now, value: 1120 }, { time: nextNow - day, value: 1075 }, { time: nextNow, value: 1090 }],
      }))
      mounted.update(data, nextNow)
      expect([...root.querySelectorAll('[data-paper-range]')]).toEqual(buttons)
      expect(document.activeElement).toBe(selected)
      expect(selected.getAttribute('aria-pressed')).toBe('true')
      expect(root.querySelector('svg title')?.textContent).toBe('账户净值曲线 · 近7天')
      expect(observationCount(root)).toBe(2)
      expect(points(root)).toBe('64.00,204.00 704.00,24.00')
      expect(root.querySelector('.paper-statistics-kpis dd')?.textContent).toBe('-25.00 USDC')
      expect(root.querySelector('.paper-statistics-kpis dd')?.className).toContain('paper-negative')
      expect(root.querySelector('.paper-equity-unit')?.textContent).toBe('USDC')
      expect(root.querySelector('.paper-contracts-table tbody')?.textContent).toContain('SOLUSDC')
      expect(root.querySelector('.paper-contracts-table tbody')?.textContent).not.toContain('BTCUSDT')
      expect(root.querySelector('.paper-contracts-table .paper-negative')?.textContent).toBe('-25.00 USDC')
    } finally {
      mounted.dispose()
    }
  })

  it('刷新未指定参考时间时沿用最近一次外层时间，区间点击读取最新快照', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const mounted = mountPaperStatistics(root, snapshot(), now)
    disposers.push(mounted.dispose)
    const nextNow = now + 40 * day
    const data = snapshot({ equity: [{ time: now, value: 1000 }, { time: nextNow, value: 1020 }] })
    mounted.update(data, nextNow)
    selectRange(root, '30d')
    expect(observationCount(root)).toBe(1)
    mounted.update(snapshot({ ...data, equity: [...data.equity, { time: nextNow + day, value: 1050 }] }))
    expect(observationCount(root)).toBe(1)
    expect(root.querySelector('svg title')?.textContent).toBe('账户净值曲线 · 近30天')
    selectRange(root, 'all')
    expect(observationCount(root)).toBe(3)
  })

  it('空账户收到已创建快照后显示范围控件，账户再次缺失时恢复空状态', () => {
    const root = document.createElement('div')
    const empty = snapshot({ account: null, statistics: null })
    const mounted = mountPaperStatistics(root, empty, now)
    disposers.push(mounted.dispose)
    expect(root.querySelectorAll('[data-paper-range]')).toHaveLength(0)
    const data = snapshot({ equity: [{ time: now, value: 1120 }] })
    mounted.update(data)
    expect(root.querySelectorAll('[data-paper-range]')).toHaveLength(3)
    expect(root.querySelector('a[href="#/paper/settings"]')).toBeNull()
    expect(observationCount(root)).toBe(1)
    const selected = root.querySelector<HTMLButtonElement>('[data-paper-range="7d"]')!
    selected.click()
    mounted.update(empty)
    expect(root.querySelectorAll('[data-paper-range]')).toHaveLength(0)
    expect(root.querySelector('svg')).toBeNull()
    expect(root.textContent).toContain('模拟账户尚未创建')
    expect([...root.querySelectorAll('.paper-statistics-kpis dd')].map(node => node.textContent)).toEqual(Array.from({ length: 6 }, () => '待统计'))
    mounted.update(snapshot({ statistics: null }))
    expect(root.querySelector('[data-paper-range="7d"]')).toBe(selected)
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect(root.textContent).toContain('暂无统计数据')
    expect(root.textContent).toContain('所选范围内暂无净值数据')
  })

  it('空账户刷新保留配置入口节点与键盘焦点', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const empty = snapshot({ account: null, statistics: null })
    const mounted = mountPaperStatistics(root, empty, now)
    disposers.push(mounted.dispose)
    const link = root.querySelector<HTMLAnchorElement>('a[href="#/paper/settings"]')!
    link.focus()
    mounted.update(empty, now + day)
    expect(root.querySelector('a[href="#/paper/settings"]')).toBe(link)
    expect(document.activeElement).toBe(link)
  })

  it('按实际时间与金额绘制坐标，并提供标题、描述和观测时间', () => {
    const root = mount(snapshot({ equity: [
      { time: now - 4 * day, value: -50 }, { time: now - 3 * day, value: 0 }, { time: now, value: 150 },
    ] }))
    expect(points(root)).toBe('64.00,204.00 224.00,159.00 704.00,24.00')
    const chart = root.querySelector('svg')!
    expect(chart.getAttribute('viewBox')).toBe('0 0 720 240')
    expect(chart.getAttribute('role')).toBe('img')
    expect(root.querySelector(`#${chart.getAttribute('aria-labelledby')}`)?.textContent).toBe('账户净值曲线 · 全部')
    expect(root.querySelector(`#${chart.getAttribute('aria-describedby')}`)?.textContent).toContain('3 条资金记录')
    expect(chart.querySelector('desc')?.textContent).toContain('-50.00 USDT')
    expect(chart.querySelector('desc')?.textContent).toContain('150.00 USDT')
    expect(chart.namespaceURI).toBe('http://www.w3.org/2000/svg')
    expect([...root.querySelectorAll('.paper-equity-period time')].map(node => node.getAttribute('datetime')))
      .toEqual([new Date(now - 4 * day).toISOString(), new Date(now).toISOString()])
    expect(observationCount(root)).toBe(3)
    expect(chart.querySelectorAll('circle')).toHaveLength(1)
  })

  it('全部、近7天、近30天只裁剪观测点，累计指标和合约表现保持提供值', () => {
    const equity = Object.freeze([
      Object.freeze({ time: now - 40 * day, value: 1000 }), Object.freeze({ time: now - 30 * day, value: 1010 }),
      Object.freeze({ time: now - 7 * day, value: 1020 }), Object.freeze({ time: now, value: 1030 }),
      Object.freeze({ time: now + day, value: 1040 }),
    ])
    const root = mount(snapshot({ equity }))
    const cumulative = root.querySelector('.paper-statistics-kpis')!.innerHTML
    const contracts = root.querySelector('.paper-contracts-panel')!.innerHTML
    expect(root.querySelector('[aria-pressed="true"]')?.getAttribute('data-paper-range')).toBe('all')
    expect(observationCount(root)).toBe(5)
    selectRange(root, '7d')
    expect(observationCount(root)).toBe(2)
    expect(points(root)).toBe('64.00,204.00 704.00,24.00')
    expect(root.querySelector('[aria-pressed="true"]')?.textContent).toBe('近7天')
    expect(root.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1)
    expect(root.querySelector('.paper-equity-panel')?.textContent).toContain('仅净值曲线按所选范围展示')
    selectRange(root, '30d')
    expect(observationCount(root)).toBe(3)
    expect(root.querySelector('[aria-pressed="true"]')?.textContent).toBe('近30天')
    expect(root.querySelector('.paper-statistics-kpis')!.innerHTML).toBe(cumulative)
    expect(root.querySelector('.paper-contracts-panel')!.innerHTML).toBe(contracts)
    expect(equity.map(point => point.value)).toEqual([1000, 1010, 1020, 1030, 1040])
    selectRange(root, 'all')
    expect(observationCount(root)).toBe(5)
  })

  it('范围内没有观测时显示明确空状态，切回全部恢复原曲线', () => {
    const root = mount(snapshot({ equity: [{ time: now - 40 * day, value: 10 }] }))
    selectRange(root, '7d')
    expect(root.querySelector('svg')).toBeNull()
    expect(root.querySelector('.paper-equity-panel')?.textContent).toContain('所选范围内暂无净值数据')
    selectRange(root, 'all')
    expect(root.querySelector('circle')?.getAttribute('cx')).toBe('384.00')
  })

  it.each([0, -20, 25])('单点净值%s居中显示，不生成无效坐标', (value) => {
    const root = mount(snapshot({ equity: [{ time: now, value }] }))
    expect(points(root)).toBe('384.00,114.00')
    expect(root.querySelector('circle')?.getAttribute('cy')).toBe('114.00')
    expect(root.querySelector('.paper-equity-panel')?.textContent).toContain(`${value.toFixed(2)} USDT`)
    expect(root.innerHTML).not.toMatch(/NaN|Infinity/)
  })

  it.each([0, -30, 30])('平直净值%s维持水平，不虚构波动', (value) => {
    const root = mount(snapshot({ equity: [{ time: now - day, value }, { time: now, value }] }))
    expect(points(root)).toBe('64.00,114.00 704.00,114.00')
    expect(root.innerHTML).not.toMatch(/NaN|Infinity/)
  })

  it('相同观测时间沿垂直线显示，输入按时间排序但不修改原数组', () => {
    const equity = Object.freeze([{ time: now, value: 20 }, { time: now - day, value: 10 }])
    const root = mount(snapshot({ equity }))
    expect(points(root)).toBe('64.00,204.00 704.00,24.00')
    expect(equity[0]?.value).toBe(20)
    const sameTime = mount(snapshot({ equity: [{ time: now, value: -10 }, { time: now, value: 10 }] }))
    expect(points(sameTime)).toBe('384.00,204.00 384.00,24.00')
  })

  it('大量观测逐点确定边界，不依赖不受限函数参数展开', () => {
    const equity = Array.from({ length: 140000 }, (_, index) => ({ time: now - 140000 + index, value: index % 2 }))
    const root = mount(snapshot({ equity }))
    expect(observationCount(root)).toBe(equity.length)
    expect(root.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(equity.length)
    expect(root.querySelector('polyline')?.getAttribute('points')?.startsWith('64.00,204.00')).toBe(true)
  }, 20000)
})

describe('统计挂载生命周期', () => {
  it('卸载幂等，旧按钮失效且不删除随后挂载的统计页', () => {
    const root = document.createElement('div')
    const data = snapshot({ equity: [{ time: now, value: 1 }] })
    const previous = mountPaperStatistics(root, data, now)
    const previousShell = root.firstElementChild!
    const button = root.querySelector<HTMLButtonElement>('[data-paper-range="7d"]')!
    const detachedHtml = previousShell.innerHTML
    const next = mountPaperStatistics(root, data, now)
    previous.dispose()
    previous.dispose()
    previous.update(snapshot({ statistics: null }), now + day)
    button.click()
    expect(previousShell.innerHTML).toBe(detachedHtml)
    expect(root.querySelector('.paper-statistics')).not.toBeNull()
    next.dispose()
    expect(root.childElementCount).toBe(0)
  })

  it('区间使用外层参考时间，不受机器日期影响且不请求接口或访问存储', () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    vi.spyOn(Date, 'now').mockReturnValue(now + 1000 * day)
    const root = mount(snapshot({ equity: [{ time: now, value: 1 }] }))
    selectRange(root, '7d')
    expect(root.querySelectorAll('circle')).toHaveLength(1)
    expect(fetcher).not.toHaveBeenCalled()
    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })
})
