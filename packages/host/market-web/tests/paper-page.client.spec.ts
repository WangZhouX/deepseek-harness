// @vitest-environment jsdom
/** 人用模拟栏目、账户草稿跨栏目保留与真实空状态。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperSnapshot as WireSnapshot } from '@deepseek-ai/dsh-host-paper-trading/types'
import { mountPaperPage } from '../src/web/paper-page.ts'

const empty: WireSnapshot = {
  account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
  meta: { revision: 0, asOf: 1700000000000, pricingStatus: 'empty', historyLimit: 50, historyTruncated: false,
    policy: { makerFeeRate: '0.0002', takerFeeRate: '0.0005', maxLeverage: 20, marginModel: 'simplified-cross',
      fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' } },
}
const account: WireSnapshot = { ...empty, account: { name: '练习账户', asset: 'USDT', initialCapital: '10000',
  balance: '10000', equity: '10000', available: '10000', margin: '0', frozen: '0', unrealizedPnl: '0', realizedPnl: '0', fees: '0', funding: '0' } }
let serverSnapshot = empty
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
beforeEach(() => {
  serverSnapshot = empty
  fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
    const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (requestUrl.includes('api/paper/decisions')) return Response.json({ records: [], nextCursor: null })
    if (options?.method === 'POST') { serverSnapshot = account; return new Response('{}') }
    return new Response(JSON.stringify(serverSnapshot))
  })
  vi.stubGlobal('fetch', fetcher)
})

const views = ['overview', 'decisions', 'positions', 'orders', 'trades', 'ledger', 'statistics', 'risk', 'settings'] as const
const titles = ['账户总览', '智能体决策', '持仓列表', '当前委托', '成交记录', '资金流水', '交易统计', '风控记录', '模拟设置']
const tables = [
  { view: 'positions', columns: ['合约', '方向', '数量', '开仓均价', '标记价格', '浮动盈亏', '保证金', '杠杆', '操作来源', '详情'] },
  { view: 'orders', columns: ['合约', '方向', '委托类型', '委托价格', '数量', '已成交', '状态', '时间', '操作来源', '详情'] },
  { view: 'trades', columns: ['平仓时间', '合约', '方向', '开仓均价', '平仓均价', '数量', '净盈亏', '双边手续费', '负责人', '详情'] },
  { view: 'ledger', columns: ['时间', '流水类型', '币种', '变动金额', '变动后余额', '关联记录', '详情'] },
  { view: 'risk', columns: ['时间', '风险级别', '合约', '触发条件', '处理结果', '操作来源', '详情'] },
] as const
let dispose: (() => void) | undefined

afterEach(async () => {
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  const { savePaperDraft } = await import('../src/web/paper-session.ts')
  savePaperDraft(null)
})

async function mount(view: typeof views[number]): Promise<HTMLElement> {
  const root = mountPending(view)
  await vi.waitFor(() => { expect(root.getAttribute('aria-busy')).toBe('false') })
  if (view === 'decisions') await vi.waitFor(() => { expect(root.querySelector('[data-paper-account-name]')?.textContent).toBe('尚未创建') })
  return root
}

function mountPending(view: typeof views[number]): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  history.replaceState(null, '', '#/paper/' + view)
  dispose = mountPaperPage(root, view, 5000)
  return root
}

describe('模拟交易空状态页面', () => {
  it('读取失败后的创建期间，重试不能启动旧账户GET', async () => {
    fetcher.mockRejectedValueOnce(new Error('暂不可用'))
    const root = await mount('settings')
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    root.querySelector<HTMLInputElement>('[name="name"]')!.value = '练习账户'
    root.querySelector<HTMLInputElement>('[name="initialCapital"]')!.value = '10000'
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    root.querySelector<HTMLButtonElement>('[data-paper-retry]')!.dispatchEvent(new MouseEvent('click'))
    expect(fetcher).toHaveBeenCalledTimes(2)
    serverSnapshot = account
    finish(new Response('{}'))
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建') })
  })

  it('首次失败清楚提示尚无数据，重试成功后清除读取错误', async () => {
    fetcher.mockRejectedValueOnce(new Error('断线'))
    const root = await mount('overview')
    expect(root.querySelector('[data-paper-message]')?.textContent).toContain('尚未获得账户数据')
    root.querySelector<HTMLButtonElement>('[data-paper-retry]')!.click()
    await vi.waitFor(() => { expect(root.querySelector<HTMLElement>('[data-paper-notice]')?.hidden).toBe(true) })
    expect(root.querySelector('.market-strip')?.textContent).toContain('尚未创建')
  })

  it('刷新断线保留资金和时间，行情过期及记录窗口按服务元数据显示', async () => {
    vi.useFakeTimers()
    serverSnapshot = account
    const root = await mount('overview')
    const time = root.querySelector('[data-paper-asof]')?.textContent
    fetcher.mockRejectedValueOnce(new Error('刷新断线'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('[data-paper-message]')?.textContent).toContain('已保留最后成功数据')
    expect(root.querySelector('[data-account-metric="balance"]')?.textContent).toContain('10,000')
    expect(root.querySelector('[data-paper-asof]')?.textContent).toBe(time)
    serverSnapshot = { ...account, meta: { ...account.meta, pricingStatus: 'stale', historyTruncated: true } }
    root.querySelector<HTMLButtonElement>('[data-paper-retry]')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(root.querySelector('[data-paper-message]')?.textContent).toContain('估值行情已过期')
    expect(root.querySelector('[data-paper-history]')?.textContent).toContain('较早记录已从本页省略')
    expect(root.querySelector('[data-paper-policy]')?.textContent).toContain('资金费结算和强平未模拟')
  })

  it('隐藏和前进后退缓存停止轮询，恢复可见后重新读取', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const root = mountPending('overview')
    expect(fetcher).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('[data-paper-retry]')!.click()
    expect(fetcher).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledOnce()
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetcher).toHaveBeenCalledOnce()
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each(['success', 'failure'] as const)('原生地址先改变后%s到达，不覆盖旧页面或导航', async (outcome) => {
    let finish!: (response: Response) => void
    let fail!: (error: Error) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve, reject) => { finish = resolve; fail = reject }))
    const root = mountPending('overview')
    const previous = root.innerHTML
    history.replaceState(null, '', '#/paper/positions')
    if (outcome === 'success') finish(new Response(JSON.stringify(account)))
    else fail(new Error('迟到失败'))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(root.innerHTML).toBe(previous)
    expect(location.hash).toBe('#/paper/positions')
  })

  it('卸载取消读取，迟到快照不能更新新页面', async () => {
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    const root = mountPending('overview')
    const signal = fetcher.mock.calls[0]?.[1]?.signal
    dispose?.()
    root.textContent = '随后页面'
    finish(new Response(JSON.stringify(account)))
    await Promise.resolve()
    await Promise.resolve()
    expect(signal?.aborted).toBe(true)
    expect(root.textContent).toBe('随后页面')
  })

  it('创建POST成功但账户未核实时保留输入，随后轮询对账成功', async () => {
    const root = await mount('settings')
    fetcher.mockResolvedValueOnce(new Response('{}'))
    root.querySelector<HTMLInputElement>('[name="name"]')!.value = '练习账户'
    root.querySelector<HTMLInputElement>('[name="initialCapital"]')!.value = '10000'
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('尚未确认账户') })
    expect(root.querySelector<HTMLInputElement>('[name="initialCapital"]')?.value).toBe('10000')
    serverSnapshot = account
    root.querySelector<HTMLButtonElement>('[data-paper-retry]')!.dispatchEvent(new MouseEvent('click'))
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建') })
  })

  it('创建被隐藏取消后，恢复可见读取服务已提交的账户', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const root = await mount('settings')
    fetcher.mockImplementationOnce((_url, options) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => { reject(new DOMException('已取消', 'AbortError')) })
    }))
    root.querySelector<HTMLInputElement>('[name="name"]')!.value = '练习账户'
    root.querySelector<HTMLInputElement>('[name="initialCapital"]')!.value = '10000'
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    const signal = fetcher.mock.calls[1]?.[1]?.signal
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(signal?.aborted).toBe(true)
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('已保留输入') })
    serverSnapshot = account
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建') })
  })

  it('创建核实响应到达前离开地址，不发布账户', async () => {
    const root = await mount('settings')
    let finish!: (response: Response) => void
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    root.querySelector<HTMLInputElement>('[name="name"]')!.value = '练习账户'
    root.querySelector<HTMLInputElement>('[name="initialCapital"]')!.value = '10000'
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    history.replaceState(null, '', '#/contracts')
    serverSnapshot = account
    finish(new Response('{}'))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(root.querySelector('[data-paper-account-name]')?.textContent).toBe('尚未创建')
  })

  it('无浏览器窗口的文档明确拒绝挂载', () => {
    const offline = document.implementation.createHTMLDocument()
    expect(() => mountPaperPage(offline.body, 'overview', 5000)).toThrow('缺少浏览器窗口')
  })

  it('创建后重新读取真实账户快照，切换栏目仍从服务恢复账户', async () => {
    let root = await mount('settings')
    const values = { name: '练习账户', initialCapital: '10000' }
    for (const [name, value] of Object.entries(values)) root.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value
    root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建') })
    expect(fetcher.mock.calls.slice(0, 3).map(([_url, options]) => options?.method ?? 'GET')).toEqual(['GET', 'POST', 'GET'])
    dispose?.()
    root = await mount('overview')
    expect(root.querySelector('[data-account-metric="balance"]')?.textContent).toContain('10,000.00 USDT')
    expect(root.querySelectorAll('[data-paper-id]')).toHaveLength(0)
    dispose?.()
    root = await mount('settings')
    expect(root.querySelector<HTMLInputElement>('[name="name"]')!.value).toBe('练习账户')
    expect(root.querySelector<HTMLInputElement>('[name="initialCapital"]')!.value).toBe('10000')
    expect(root.querySelectorAll('[data-paper-mode], [data-paper-demo]')).toHaveLength(0)
  })
  it.each(views)('%s 保留九个栏目链接、唯一主标题及当前目录语义', async (view) => {
    const root = await mount(view)
    expect(root.querySelectorAll('main')).toHaveLength(1)
    expect(root.querySelectorAll('h1')).toHaveLength(1)
    expect(root.querySelector('h1')?.textContent).toBe(titles[views.indexOf(view)])
    const navigation = root.querySelector('nav[aria-label="模拟交易栏目"]')
    expect([...navigation!.querySelectorAll('a')].map(link => link.textContent)).toEqual(titles)
    expect([...navigation!.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual(views.map(key => '#/paper/' + key))
    expect(navigation!.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(navigation!.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('#/paper/' + view)
    expect(root.querySelector('.top-nav [aria-current="page"]')?.textContent).toBe('模拟交易')
    expect(root.querySelector('.market-strip')?.textContent).toContain('尚未创建')
    expect(root.querySelector('.header-tools')?.textContent).toContain('尚未创建')
    expect(root.querySelectorAll('#market-total, #market-up, #market-down, #market-pause')).toHaveLength(0)
    expect(root.querySelector('.sidebar')?.textContent).not.toContain('数据目录')
    expect(root.querySelector('main a[href="#/contracts"]')).not.toBeNull()
  })

  it.each(tables)('$view 保留真实字段与完整空行，并提供可用链接', async ({ view, columns }) => {
    const root = await mount(view)
    expect([...root.querySelectorAll('thead th')].map(node => node.textContent)).toEqual(columns)
    expect(root.querySelectorAll('thead th[scope="col"]')).toHaveLength(columns.length)
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(root.querySelector('tbody td')?.getAttribute('colspan')).toBe(String(columns.length))
    expect(root.querySelector('tbody')?.textContent).toContain('模拟账户尚未创建')
    expect(root.querySelector('tbody a[href="#/paper/overview"]')).not.toBeNull()
    const scroll = root.querySelector('.table-scroll')
    expect(scroll?.getAttribute('tabindex')).toBe('0')
    const label = scroll!.getAttribute('aria-labelledby')!
    expect(root.querySelector('#' + label)?.textContent).toBe(titles[views.indexOf(view)])
  })

  it('账户未创建时资金指标使用占位符，持仓与委托入口可用', async () => {
    const root = await mount('overview')
    expect([...root.querySelectorAll('.paper-metrics dt')].map(node => node.textContent)).toEqual(['初始资金', '账户余额', '账户权益', '可用余额', '保证金', '冻结金额', '浮动盈亏', '已实现盈亏', '累计手续费', '累计资金费'])
    expect([...root.querySelectorAll('.paper-metrics dd')].map(node => node.textContent)).toEqual(Array.from({ length: 10 }, () => '—'))
    expect(root.querySelector('main a[href="#/paper/positions"]')).not.toBeNull()
    expect(root.querySelector('main a[href="#/paper/orders"]')).not.toBeNull()
    expect(root.querySelectorAll('[data-paper-mode], [data-paper-demo], [data-paper-id]')).toHaveLength(0)
  })

  it('统计保留待统计指标和空净值区域，不生成曲线或零值', async () => {
    const root = await mount('statistics')
    expect([...root.querySelectorAll('.paper-metrics dt')].map(node => node.textContent)).toEqual(['累计净收益', '累计收益率', '累计最大回撤', '累计胜率', '累计平仓次数', '累计盈亏比'])
    expect([...root.querySelectorAll('.paper-metrics dd')].map(node => node.textContent)).toEqual(Array.from({ length: 6 }, () => '待统计'))
    expect(root.querySelector('main')?.textContent).toContain('净值曲线')
    expect(root.querySelector('main')?.textContent).toContain('模拟账户尚未创建')
    expect(root.querySelectorAll('canvas, main svg')).toHaveLength(0)
    expect(root.querySelector('.paper-statistics')?.textContent).not.toMatch(/0(?:\.0+)?%|\b0\b/)
  })

  it('账户设置只需名称、初始资金与结算币，不要求交易费用或风险参数', async () => {
    const root = await mount('settings')
    expect([...root.querySelectorAll('.paper-field > span:first-child')].map(node => node.textContent)).toEqual(['账户名称', '初始资金', '结算币'])
    expect(root.querySelectorAll('input')).toHaveLength(2)
    expect(root.querySelectorAll('select')).toHaveLength(1)
    expect(root.querySelector('button[type="submit"]')?.textContent).toBe('创建模拟账户')
    expect(root.querySelector('main')?.textContent).toContain('资金费结算和强平未模拟')
  })

  it('成交记录说明全部平仓后展示净盈亏，并提供未结束交易的持仓入口', async () => {
    serverSnapshot = account
    const root = await mount('trades')
    expect(root.querySelector('.page-heading p')?.textContent).toContain('全部平仓')
    expect(root.querySelector('.page-heading p')?.textContent).toContain('净盈亏')
    expect(root.querySelector('.paper-empty a[href="#/paper/positions"]')?.textContent).toBe('查看持仓列表')
    expect(root.querySelector('main')?.textContent).toContain('人工或智能体')
    expect(root.querySelectorAll('textarea, [role="log"]')).toHaveLength(0)
  })

  it('各栏目读取服务快照、重复卸载不访问存储或接管Hash', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem')
    const clear = vi.spyOn(Storage.prototype, 'clear')
    for (const view of views) {
      const root = await mount(view)
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      window.dispatchEvent(new PopStateEvent('popstate'))
      expect(root.querySelector('h1')?.textContent).toBe(titles[views.indexOf(view)])
      dispose?.()
      dispose?.()
      expect(root.childElementCount).toBe(0)
    }
    expect(fetcher).toHaveBeenCalledTimes(views.length + 1)
    expect(fetcher.mock.calls.filter(([url]) => url === 'api/paper/snapshot')).toHaveLength(views.length)
    expect(fetcher.mock.calls.filter(([url]) => url === 'api/paper/decisions?limit=50')).toHaveLength(1)
    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(removeItem).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
  })

  it('旧页面卸载只释放自身节点，不移除随后挂载的页面', async () => {
    const root = await mount('overview')
    const previousDispose = dispose!
    const { mountPaperPage } = await import('../src/web/paper-page.ts')
    history.replaceState(null, '', '#/paper/positions')
    dispose = mountPaperPage(root, 'positions', 5000)
    previousDispose()
    expect(root.querySelector('h1')?.textContent).toBe('持仓列表')
  })

  it('第一次HTTP读取完成后结束外层路由的加载语义', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    root.setAttribute('aria-busy', 'true')
    const { mountPaperPage } = await import('../src/web/paper-page.ts')
    history.replaceState(null, '', '#/paper/overview')
    dispose = mountPaperPage(root, 'overview', 5000)
    expect(root.getAttribute('aria-busy')).toBe('true')
    await vi.waitFor(() => { expect(root.getAttribute('aria-busy')).toBe('false') })
  })

  it('保存账户、委托与设置的可见结构快照', async () => {
    const states = []
    for (const view of ['overview', 'orders', 'settings'] as const) {
      const root = await mount(view)
      expect(root.querySelector('h1')?.textContent).toBe(titles[views.indexOf(view)])
      states.push({ view, header: root.querySelector('.site-header')?.textContent?.replace(/\s+/g, ' ').trim(),
        navigation: [...root.querySelectorAll('.sidebar a')].map(link => ({ text: link.textContent, href: link.getAttribute('href'), current: link.getAttribute('aria-current') })),
        main: root.querySelector('main')?.innerHTML.replace(/\s+/g, ' ').trim() })
      dispose?.()
    }
    expect(states).toMatchSnapshot()
  })
})
