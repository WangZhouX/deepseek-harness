// @vitest-environment jsdom
/** 模拟交易记录在浏览器内的组合筛选、分页、导出与详情生命周期。 */
import type { PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaperOrder, PaperRecordId, PaperSnapshot, PaperTableView } from '../src/web/paper-types.ts'
import * as ui from '../src/web/paper-ui.ts'
import * as dialogs from '../src/web/paper-dialog.ts'

const start = new Date(2026, 8, 1, 8).getTime()
const id = (value: string): PaperRecordId => value as PaperRecordId
const actor = { kind: 'agent', name: '趋势助手', id: 'agent:trend' as PaperActorId } as const
const account = { name: '测试账户', asset: 'USDT', initialCapital: 1000, balance: 1000, equity: 1010,
  available: 900, margin: 100, frozen: 0, unrealizedPnl: 10, realizedPnl: 0, fees: 1, funding: 0 }
const orders: PaperOrder[] = Array.from({ length: 36 }, (_, index) => ({
  id: id('order-' + String(index)), product: index % 3 === 0 ? 'coinm' : 'usdm', symbol: index % 3 === 0 ? 'BTCUSD_PERP' : 'ETHUSDT',
  side: index % 4 === 0 ? 'short' : 'long', type: index % 2 === 0 ? 'limit' : 'market', price: index % 2 === 0 ? 2000 : null,
  quantity: 4, filled: index % 2 === 0 ? 1 : 0, quantityAsset: 'ETH', status: index % 2 === 0 ? 'partial' : 'new',
  createdAt: start + index * 1000, actor: index % 2 === 0 ? actor : { kind: 'human', name: '小王', id: 'human:wang' as PaperActorId }, priceAsset: 'USDT',
}))
const snapshot: PaperSnapshot = {
  meta: null, account, positions: [{ id: id('position-1'), product: 'usdm', symbol: 'ETHUSDT', side: 'long', quantity: 2,
    entryPrice: 2000, markPrice: 2005, unrealizedPnl: 10, margin: 400, leverage: 10, openedAt: start, actor,
    takeProfit: 2100, stopLoss: null, quantityAsset: 'ETH', priceAsset: 'USDT', marginAsset: 'USDT', pnlAsset: 'USDT' }],
  orders,
  trades: [{ id: id('trade-1'), orderId: id('order-1'), product: 'coinm', symbol: 'BTCUSD_PERP', side: 'short',
    price: 60000, quantity: 2, amount: 200, fee: 0.0001, occurredAt: start, actor: { kind: 'human', name: '小王', id: 'human:wang' as PaperActorId },
    quantityAsset: '张', priceAsset: 'USD', amountAsset: 'USD', feeAsset: 'BTC' }],
  closedTrades: [{ id: id('closed-1'), orderId: id('close-order-1'), product: 'coinm', symbol: 'BTCUSD_PERP', side: 'short',
    entryPrice: 62000, exitPrice: 60000, quantity: 2, amount: 200, fee: 0.0001, realizedPnl: 0.0002, netPnl: 0.0001,
    openedAt: start, closedAt: start + 60000, actor, closeActor: { kind: 'human', name: '小王', id: 'human:wang' as PaperActorId },
    actors: [actor, { kind: 'agent', name: '协作助手', id: 'agent:collaborator' as PaperActorId }, { kind: 'human', name: '小王', id: 'human:wang' as PaperActorId }],
    quantityAsset: '张', priceAsset: 'USD', amountAsset: 'USD', feeAsset: 'BTC', pnlAsset: 'BTC' }],
  ledger: [{ id: id('ledger-1'), type: 'fee', asset: 'BTC', amount: -0.0001, balance: 0.5, occurredAt: start, reference: '=1+1,<script>"' }],
  risk: [{ id: id('risk-1'), severity: 'warning', symbol: 'ETHUSDT', condition: '<img src=x onerror=alert(1)>',
    result: '仅记录', occurredAt: start, actor }], equity: [], statistics: null,
}
let dispose: (() => void) | undefined
let update: ((data: PaperSnapshot) => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  update = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(view: PaperTableView, data: PaperSnapshot = snapshot): Promise<HTMLElement> {
  const root = document.createElement('div')
  document.body.append(root)
  const { mountPaperRecords } = await import('../src/web/paper-records.ts')
  const handle = mountPaperRecords(root, view, data)
  dispose = handle.dispose
  update = handle.update
  return root
}

function select(root: HTMLElement, name: string, value: string): void {
  const control = root.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!
  control.value = value
  control.dispatchEvent(new Event('change', { bubbles: true }))
}

function click(root: ParentNode, action: string): void {
  root.querySelector<HTMLButtonElement>(`[data-paper-action="${action}"]`)!.click()
}

function rowIds(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll('tbody tr[data-paper-id]')].map(row => row.getAttribute('data-paper-id'))
}

describe('模拟交易记录', () => {
  it('仅展示全部平仓的交易周期；原始开仓成交仍留在持仓而不进入成交记录', async () => {
    const root = await mount('trades', { ...snapshot, closedTrades: [] })
    expect(rowIds(root)).toEqual([])
    expect(root.querySelector('tbody')?.textContent).toContain('暂无已平仓交易')
    expect(root.querySelector('tbody')?.textContent).toContain('未结束的交易请在持仓列表查看')
    expect(root.querySelector('tbody a[href="#/paper/positions"]')).not.toBeNull()
    expect(root.querySelector<HTMLButtonElement>('[data-paper-action="export"]')?.disabled).toBe(true)
    update!(snapshot)
    expect(rowIds(root)).toEqual(['closed-1'])
    expect(root.querySelector('tbody')?.textContent).not.toContain('trade-1')
  })

  it('平仓交易显示净盈亏正负色、双边费用和开平仓信息，详情与 CSV 保留全部参与者', async () => {
    const closed = snapshot.closedTrades[0]!
    const downloader = vi.spyOn(ui, 'downloadPaperCsv').mockImplementation(() => {})
    const root = await mount('trades', { ...snapshot, closedTrades: [closed,
      { ...closed, id: id('closed-loss'), netPnl: -0.0003, realizedPnl: -0.0002 },
      { ...closed, id: id('closed-flat'), netPnl: 0, realizedPnl: 0.0001, actor: { kind: 'agent', name: '独立助手', id: 'agent:independent' as PaperActorId },
        closeActor: { kind: 'agent', name: '独立助手', id: 'agent:independent' as PaperActorId }, actors: [{ kind: 'agent', name: '独立助手', id: 'agent:independent' as PaperActorId }] },
    ] })
    expect(root.querySelector('.paper-positive')?.textContent).toBe('0.0001 BTC')
    expect(root.querySelector('.paper-negative')?.textContent).toBe('-0.0003 BTC')
    expect(root.querySelector('[data-paper-id="closed-flat"] .paper-positive, [data-paper-id="closed-flat"] .paper-negative')).toBeNull()
    expect([...root.querySelectorAll('thead th')].map(node => node.textContent)).toContain('净盈亏')
    expect([...root.querySelectorAll('thead th')].map(node => node.textContent)).toContain('双边手续费')
    expect(root.querySelector('tbody')?.textContent).toContain('62,000.00 USD')
    expect(root.querySelector('tbody')?.textContent).toContain('60,000.00 USD')
    for (const source of ['human', 'actor:human:wang', 'actor:agent:collaborator']) {
      select(root, 'source', source)
      expect(rowIds(root)).toEqual(['closed-1', 'closed-loss'])
    }
    click(root, 'details')
    const details = document.querySelector('[role="dialog"]')!
    expect(details.textContent).toContain('开仓时间2026/09/01 08:00:00')
    expect(details.textContent).toContain('平仓时间2026/09/01 08:01:00')
    expect(details.textContent).toContain('毛盈亏0.0002 BTC')
    expect(details.textContent).toContain('开仓负责者智能体 · 趋势助手')
    expect(details.textContent).toContain('平仓操作者人工 · 小王')
    expect(details.textContent).toContain('参与者智能体 · 趋势助手、智能体 · 协作助手、人工 · 小王')
    click(root, 'export')
    const exported = downloader.mock.calls[0]![2]
    expect(exported[0]).toEqual(expect.arrayContaining(['净盈亏', '毛盈亏', '双边手续费', '开仓时间', '平仓时间', '开仓负责者', '平仓操作者', '参与者']))
    expect(exported[1]?.join(' ')).toContain('智能体 · 协作助手')
  })

  it('快照刷新保留搜索节点、焦点、光标和筛选分页，仅在新末页之前夹紧页码', async () => {
    const many = Array.from({ length: 65 }, (_, index) => ({ ...orders[2]!, id: id(`refresh-${index}`), createdAt: start + index }))
    const root = await mount('orders', { ...snapshot, orders: many })
    for (const [name, value] of Object.entries({ product: 'usdm', side: 'long', type: 'limit', status: 'partial', source: 'actor:agent:trend', sort: 'oldest', pageSize: '20' })) select(root, name, value)
    const selected = [...root.querySelectorAll<HTMLSelectElement>('select')].map(control => ({ control, value: control.value }))
    const search = root.querySelector<HTMLInputElement>('input[name="search"]')!
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    click(root, 'next')
    click(root, 'next')
    search.focus()
    search.setSelectionRange(1, 2)
    update!({ ...snapshot, orders: many.slice(0, 45).map(row => ({ ...row, price: 9876 })) })
    expect(root.querySelector('input[name="search"]')).toBe(search)
    expect(document.activeElement).toBe(search)
    expect([search.value, search.selectionStart, search.selectionEnd]).toEqual(['ETH', 1, 2])
    for (const { control, value } of selected) {
      expect(root.querySelector(`select[name="${control.name}"]`)).toBe(control)
      expect(control.value).toBe(value)
    }
    expect(rowIds(root)).toEqual(['refresh-40', 'refresh-41', 'refresh-42', 'refresh-43', 'refresh-44'])
    expect(root.querySelector('tbody')?.textContent).toContain('9,876.00 USDT')
    expect(root.querySelector('.paper-page-status')?.textContent).toBe('第 3 / 3 页')
    update!({ ...snapshot, orders: many.slice(0, 25) })
    expect(root.querySelector('.paper-page-status')?.textContent).toBe('第 2 / 2 页')
    expect(rowIds(root)).toEqual(['refresh-20', 'refresh-21', 'refresh-22', 'refresh-23', 'refresh-24'])
    expect(document.activeElement).toBe(search)
    expect([search.selectionStart, search.selectionEnd]).toEqual([1, 2])
  })

  it.each(['orders', 'ledger'] as const)('%s 动态筛选更新后保留已消失选值和焦点，并能选择新选项', async (view) => {
    const root = await mount(view)
    const name = view === 'orders' ? 'source' : 'asset'
    const value = view === 'orders' ? 'actor:agent:trend' : 'BTC'
    const label = view === 'orders' ? '智能体 · 趋势助手' : 'BTC'
    select(root, name, value)
    const control = root.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!
    control.focus()
    const newValue = view === 'orders' ? 'actor:human:new' : 'USDC'
    const data = { ...snapshot,
      orders: [{ ...orders[0]!, actor: { kind: 'human', name: '新来源', id: 'human:new' as PaperActorId } as const }],
      ledger: [{ ...snapshot.ledger[0]!, asset: 'USDC' }],
    }
    update!(data)
    expect(document.activeElement).toBe(control)
    expect(control.value).toBe(value)
    expect([...control.options].find(option => option.value === value)?.textContent).toBe(label)
    expect([...control.options].some(option => option.value === newValue)).toBe(true)
    expect(rowIds(root)).toEqual([])
    update!({ ...data, orders: [], ledger: [] })
    expect(control.value).toBe(value)
    expect(rowIds(root)).toEqual([])
    update!(data)
    select(root, name, newValue)
    expect(rowIds(root)).toHaveLength(1)
    click(root, 'reset')
    expect(control.value).toBe('')
    expect(rowIds(root)).toHaveLength(1)
  })

  it('快照刷新按记录编号保留详情按钮焦点，保持打开的详情和回焦目标', async () => {
    const root = await mount('orders')
    const trigger = root.querySelector<HTMLButtonElement>('button[data-paper-id="order-34"]')!
    trigger.focus()
    const changed = { ...snapshot, orders: orders.map(row => row.id === id('order-34') ? { ...row, createdAt: start + 100_000, filled: 4, status: 'cancelled' as const } : row) }
    update!(changed)
    expect(document.activeElement).toBe(trigger)
    expect(root.querySelector('button[data-paper-id="order-34"]')).toBe(trigger)
    expect(rowIds(root)[0]).toBe('order-34')
    expect(trigger.closest('tr')?.textContent).toContain('已撤销')
    trigger.click()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const close = dialog.querySelector<HTMLButtonElement>('[data-paper-dialog-close]')!
    update!(snapshot)
    expect(document.querySelector('[role="dialog"]')).toBe(dialog)
    expect(document.activeElement).toBe(close)
    close.click()
    expect(document.activeElement).toBe(trigger)
    trigger.click()
    const open = document.querySelector('[role="dialog"]')!
    update!({ ...snapshot, orders: [] })
    expect(document.querySelector('[role="dialog"]')).toBe(open)
    expect(open.textContent).toContain('order-34')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).not.toBe(trigger)
  })

  it('卸载或被新挂载替换后，旧句柄刷新不会改变新页面或焦点', async () => {
    const root = await mount('orders')
    const oldUpdate = update!
    const oldDispose = dispose!
    const { mountPaperRecords } = await import('../src/web/paper-records.ts')
    const current = mountPaperRecords(root, 'positions', snapshot)
    dispose = current.dispose
    const search = root.querySelector<HTMLInputElement>('input')!
    search.focus()
    const before = root.innerHTML
    oldUpdate({ ...snapshot, orders: [] })
    expect(root.innerHTML).toBe(before)
    expect(document.activeElement).toBe(search)
    oldDispose()
    oldUpdate(snapshot)
    expect(root.innerHTML).toBe(before)
    current.dispose()
    current.update(snapshot)
    expect(root.childElementCount).toBe(0)
  })

  it('组合筛选完整数据、按时间排序后分页，输入时保留焦点和光标', async () => {
    const root = await mount('orders')
    expect(root.querySelector('.paper-export-note')?.textContent).toContain('当前快照窗口')
    expect(rowIds(root)).toEqual(Array.from({ length: 10 }, (_, index) => 'order-' + String(35 - index)))
    click(root, 'next')
    expect(rowIds(root)[0]).toBe('order-25')
    select(root, 'product', 'usdm')
    select(root, 'side', 'long')
    select(root, 'type', 'limit')
    select(root, 'status', 'partial')
    select(root, 'source', 'agent')
    const search = root.querySelector<HTMLInputElement>('input[name="search"]')!
    search.focus()
    search.value = 'ETH'
    search.setSelectionRange(1, 2)
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(document.activeElement).toBe(search)
    expect(root.querySelector('input[name="search"]')).toBe(search)
    expect(search.selectionStart).toBe(1)
    expect(search.selectionEnd).toBe(2)
    expect(rowIds(root)).toEqual(['order-34', 'order-26', 'order-22', 'order-14', 'order-10', 'order-2'])
    expect(root.querySelector('.paper-record-count')?.textContent).toBe('共 6 条')
    expect(root.querySelector('.paper-page-status')?.textContent).toBe('第 1 / 1 页')
  })

  it('重置、每页数量和排序会回到首页，分页按钮不越界', async () => {
    const root = await mount('orders')
    expect(root.querySelector<HTMLButtonElement>('[data-paper-action="previous"]')?.disabled).toBe(true)
    click(root, 'previous')
    expect(rowIds(root)[0]).toBe('order-35')
    click(root, 'next')
    select(root, 'pageSize', '20')
    expect(rowIds(root)).toHaveLength(20)
    expect(rowIds(root)[0]).toBe('order-35')
    click(root, 'next')
    expect(rowIds(root)).toHaveLength(16)
    click(root, 'next')
    expect(rowIds(root)[0]).toBe('order-15')
    expect(root.querySelector<HTMLButtonElement>('[data-paper-action="next"]')?.disabled).toBe(true)
    click(root, 'previous')
    select(root, 'sort', 'oldest')
    expect(rowIds(root)[0]).toBe('order-0')
    select(root, 'pageSize', '50')
    expect(rowIds(root)).toHaveLength(36)
    select(root, 'source', 'human')
    click(root, 'reset')
    expect(rowIds(root)[0]).toBe('order-35')
    expect(rowIds(root)).toHaveLength(10)
    expect(root.querySelector<HTMLSelectElement>('select[name="source"]')?.value).toBe('')
  })

  it('按具体来源姓名筛选并搜索编号，提交搜索不会刷新页面', async () => {
    const root = await mount('orders')
    select(root, 'source', 'actor:agent:trend')
    expect(rowIds(root)).toHaveLength(10)
    expect(root.querySelector('.paper-record-count')?.textContent).toBe('共 18 条')
    const search = root.querySelector<HTMLInputElement>('input[name="search"]')!
    search.value = 'order-34'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const event = new Event('submit', { bubbles: true, cancelable: true })
    root.querySelector('form')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(rowIds(root)).toEqual(['order-34'])
    search.value = '小王'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(rowIds(root)).toEqual([])
    select(root, 'source', '')
    expect(rowIds(root)).toHaveLength(10)
    expect(root.querySelector('.paper-record-count')?.textContent).toBe('共 18 条')
  })

  it('只导出当前筛选的全部页，包含编号、单位和来源，并给出结果反馈', async () => {
    const downloader = vi.spyOn(ui, 'downloadPaperCsv').mockImplementation(() => {})
    const root = await mount('orders')
    select(root, 'source', 'agent')
    click(root, 'next')
    expect(rowIds(root)).toHaveLength(8)
    click(root, 'export')
    expect(downloader).toHaveBeenCalledTimes(1)
    const [owner, filename, exported] = downloader.mock.calls[0]!
    expect(owner).toBe(document)
    expect(filename).toBe('paper-orders.csv')
    expect(exported).toHaveLength(19)
    expect(exported[0]).toContain('记录编号')
    expect(exported[1]).toContain('order-34')
    expect(exported.at(-1)).toContain('order-0')
    expect(exported[1]?.join(' ')).toContain('ETH')
    expect(exported[1]?.join(' ')).toContain('USDT')
    expect(exported[1]?.join(' ')).toContain('智能体 · 趋势助手')
    expect(root.querySelector('[role="status"]')?.textContent).toBe('已导出 18 条筛选结果。')
    select(root, 'side', 'short')
    expect(root.querySelector('[role="status"]')?.textContent).toBe('')
  })

  it('下载失败显示可见反馈；无匹配记录禁用导出并可重置', async () => {
    vi.spyOn(ui, 'downloadPaperCsv').mockImplementation(() => { throw new Error('download blocked') })
    const root = await mount('orders')
    click(root, 'export')
    expect(root.querySelector('[role="status"]')?.textContent).toBe('导出失败，请重试。')
    const search = root.querySelector<HTMLInputElement>('input[name="search"]')!
    search.value = '不存在的记录'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(root.querySelector('tbody')?.textContent).toContain('没有符合筛选条件的记录')
    expect(root.querySelector('tbody')?.textContent).not.toContain('尚未创建')
    expect(root.querySelector<HTMLButtonElement>('[data-paper-action="export"]')?.disabled).toBe(true)
    expect(root.querySelector<HTMLButtonElement>('[data-paper-action="next"]')?.disabled).toBe(true)
    expect(root.querySelector('.paper-page-status')?.textContent).toBe('第 1 / 1 页')
    click(root, 'reset')
    expect(rowIds(root)).toHaveLength(10)
    expect(search.value).toBe('')
  })

  it.each(['positions', 'orders', 'trades', 'ledger', 'risk'] as const)('%s 区分未创建账户与已有账户的空记录', async (view) => {
    const empty = { ...snapshot, account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [] }
    const root = await mount(view, empty)
    expect(root.querySelector('tbody')?.textContent).toContain('模拟账户尚未创建')
    expect(root.querySelector('tbody a[href="#/paper/settings"]')).not.toBeNull()
    expect(root.querySelector('tbody td')?.getAttribute('colspan')).toBe(String(root.querySelectorAll('thead th').length))
    expect(root.querySelectorAll('thead th[scope="col"]')).toHaveLength(root.querySelectorAll('thead th').length)
    dispose?.()
    const second = await mount(view, { ...empty, account })
    expect(second.querySelector('tbody')?.textContent).toContain(view === 'trades' ? '未结束的交易请在持仓列表查看' : '当前账户在此栏目尚无记录')
    expect(second.querySelector('tbody')?.textContent).not.toContain('尚未创建')
  })

  it.each(['positions', 'orders', 'trades', 'ledger', 'risk'] as const)('%s 详情显示编号和全部已提供字段，合约链接保留返回栏目', async (view) => {
    const root = await mount(view)
    const trigger = root.querySelector<HTMLButtonElement>('[data-paper-action="details"]')!
    trigger.focus()
    trigger.click()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain(view === 'orders' ? 'order-35' : view === 'positions' ? 'position-1' : view === 'trades' ? 'closed-1' : view === 'ledger' ? 'ledger-1' : 'risk-1')
    expect(dialog.querySelectorAll('dt')).toHaveLength(({ positions: 14, orders: 11, trades: 17, ledger: 7, risk: 7 })[view])
    const values = Object.fromEntries<string>([...dialog.querySelectorAll('.paper-record-detail > div')].map(node =>
      [node.querySelector('dt')!.textContent, node.querySelector('dd')!.textContent] as const))
    if (view === 'positions') expect(values).toMatchObject({
      合约类型: 'U 本位合约', 方向: '多', 数量: '2.00 ETH', 开仓均价: '2,000.00 USDT', 标记价格: '2,005.00 USDT',
      浮动盈亏: '10.00 USDT', 保证金: '400.00 USDT', 杠杆: '10.00 倍', 开仓时间: '2026/09/01 08:00:00',
      操作来源: '智能体 · 趋势助手', 止盈价格: '2,100.00 USDT', 止损价格: '—',
    })
    if (view === 'orders') expect(values).toMatchObject({
      合约类型: 'U 本位合约', 方向: '多', 记录类型: '市价', 价格: '—', 数量: '4.00 ETH',
      已成交: '0.00000000 / 4.00 ETH', 状态: '待成交', 委托时间: '2026/09/01 08:00:35', 操作来源: '人工 · 小王',
    })
    if (view === 'trades') expect(values).toMatchObject({
      关联委托编号: 'close-order-1', 合约类型: '币本位合约', 方向: '空', 开仓均价: '62,000.00 USD', 平仓均价: '60,000.00 USD', 数量: '2.00 张',
      成交额: '200.00 USD', 双边手续费: '0.0001 BTC', 毛盈亏: '0.0002 BTC', 净盈亏: '0.0001 BTC',
      开仓时间: '2026/09/01 08:00:00', 平仓时间: '2026/09/01 08:01:00', 开仓负责者: '智能体 · 趋势助手', 平仓操作者: '人工 · 小王',
      参与者: '智能体 · 趋势助手、智能体 · 协作助手、人工 · 小王',
    })
    if (view === 'ledger') expect(values).toMatchObject({
      记录类型: '手续费', 币种: 'BTC', 变动金额: '-0.0001 BTC', 变动后余额: '0.50 BTC',
      时间: '2026/09/01 08:00:00', 关联记录: '=1+1,<script>"',
    })
    if (view === 'risk') expect(values).toMatchObject({
      风险级别: '警告', 合约: 'ETHUSDT', 触发条件: '<img src=x onerror=alert(1)>', 处理结果: '仅记录',
      时间: '2026/09/01 08:00:00', 操作来源: '智能体 · 趋势助手',
    })
    const market = dialog.querySelector<HTMLAnchorElement>('a[href^="#/contract/"]')
    if (view === 'positions' || view === 'orders' || view === 'trades') {
      expect(market).not.toBeNull()
      const query = new URLSearchParams(market!.getAttribute('href')!.split('?')[1])
      expect(query.get('return')).toBe('#/paper/' + view)
      expect(query.get('interval')).toBe('15m')
    } else expect(market).toBeNull()
    if (view === 'positions') {
      expect(dialog.textContent).toContain('止盈价格')
      expect(dialog.textContent).toContain('止损价格—')
      expect(dialog.textContent).toContain('ETH')
    }
    if (view === 'trades') {
      expect(dialog.textContent).toContain('关联委托编号close-order-1')
      expect(dialog.textContent).toContain('BTC')
      expect(dialog.textContent).toContain('USD')
      expect(dialog.textContent).toContain('张')
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('详情失败反馈可见，重复打开和卸载会移除弹窗与监听', async () => {
    const root = await mount('orders')
    const open = vi.spyOn(dialogs, 'openPaperDialog')
    open.mockImplementationOnce(() => { throw new Error('dialog blocked') })
    click(root, 'details')
    expect(root.querySelector('[role="status"]')?.textContent).toBe('详情打开失败，请重试。')
    click(root, 'details')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(root.querySelector('[role="status"]')?.textContent).toBe('')
    document.querySelector<HTMLButtonElement>('[data-paper-dialog-close]')!.click()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    click(root, 'details')
    root.querySelectorAll<HTMLButtonElement>('[data-paper-action="details"]')[1]!.click()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('order-34')
    const section = root.querySelector<HTMLElement>('.paper-records')!
    const search = section.querySelector<HTMLInputElement>('input')!
    dispose?.()
    dispose?.()
    const before = section.innerHTML
    expect(root.childElementCount).toBe(0)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    search.dispatchEvent(new Event('input', { bubbles: true }))
    section.dispatchEvent(new Event('change', { bubbles: true }))
    click(section, 'next')
    expect(section.innerHTML).toBe(before)
  })

  it('旧挂载的释放不会移除新表格或抢回焦点', async () => {
    const root = await mount('positions')
    click(root, 'details')
    const previousDispose = dispose!
    const { mountPaperRecords } = await import('../src/web/paper-records.ts')
    dispose = mountPaperRecords(root, 'orders', snapshot).dispose
    const search = root.querySelector<HTMLInputElement>('input')!
    search.focus()
    previousDispose()
    expect(root.querySelector('h2')?.textContent).toBe('当前委托')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(search)
  })

  it('保留小额单位、盈亏颜色、委托进度和风控级别，所有特殊文本按文本展示', async () => {
    const position = snapshot.positions[0]!
    const root = await mount('positions', { ...snapshot, positions: [position, { ...position, id: id('position-2'), side: 'short', unrealizedPnl: -10,
      actor: { kind: 'agent', name: '<svg onload=alert(1)>', id: 'agent:escaped' as PaperActorId }, takeProfit: null, stopLoss: 1990 }] })
    expect(root.querySelector('.paper-positive')?.textContent).toContain('10')
    expect(root.querySelector('.paper-negative')?.textContent).toContain('-10')
    expect(root.querySelectorAll('svg')).toHaveLength(0)
    expect(root.querySelector('tbody')?.textContent).toContain('<svg onload=alert(1)>')
    dispose?.()
    const tradeRoot = await mount('trades')
    expect(tradeRoot.querySelector('tbody')?.textContent).toContain('0.0001 BTC')
    dispose?.()
    const orderRoot = await mount('orders')
    expect(orderRoot.querySelectorAll('progress')).toHaveLength(10)
    expect([...orderRoot.querySelectorAll('progress')].map(node => node.value)).toContain(25)
    dispose?.()
    const riskRoot = await mount('risk')
    expect(riskRoot.querySelector('.paper-risk-warning')?.textContent).toBe('警告')
    expect(riskRoot.querySelectorAll('img')).toHaveLength(0)
    expect(riskRoot.querySelector('tbody')?.textContent).toContain('<img src=x onerror=alert(1)>')
    click(riskRoot, 'details')
    expect(document.querySelector('[role="dialog"] img')).toBeNull()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('流水的类型、币种筛选和文本导出保留特殊字符且阻止公式解释', async () => {
    const downloader = vi.spyOn(ui, 'downloadPaperCsv').mockImplementation(() => {})
    const root = await mount('ledger', { ...snapshot, ledger: [...snapshot.ledger, { ...snapshot.ledger[0]!, id: id('ledger-2'), asset: 'USDT', type: 'funding', amount: 1 }] })
    select(root, 'type', 'fee')
    select(root, 'asset', 'BTC')
    expect(rowIds(root)).toEqual(['ledger-1'])
    click(root, 'export')
    const exported = downloader.mock.calls[0]![2]
    expect(exported).toHaveLength(2)
    expect(exported[1]).toContain('=1+1,<script>"')
    const csv = ui.paperCsv(exported)
    expect(csv).toContain("'=1+1,<script>")
    expect(csv).toContain('""')
    expect(root.querySelectorAll('script')).toHaveLength(0)
  })

  it('挂载、筛选、分页、详情和卸载均不访问网络或浏览器存储', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const get = vi.spyOn(Storage.prototype, 'getItem')
    const set = vi.spyOn(Storage.prototype, 'setItem')
    const remove = vi.spyOn(Storage.prototype, 'removeItem')
    const clear = vi.spyOn(Storage.prototype, 'clear')
    vi.spyOn(ui, 'downloadPaperCsv').mockImplementation(() => {})
    for (const view of ['positions', 'orders', 'trades', 'ledger', 'risk'] as const) {
      const root = await mount(view)
      const search = root.querySelector<HTMLInputElement>('input')!
      search.value = view === 'ledger' ? 'BTC' : view === 'orders' ? 'ETH' : 'ETHUSDT'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      select(root, 'sort', 'oldest')
      click(root, 'reset')
      click(root, 'next')
      click(root, 'export')
      click(root, 'details')
      dispose?.()
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
  })

  it('显示零盈亏、无合约风控、零数量委托与止损/完成/撤销分类', async () => {
    const root = await mount('positions', { ...snapshot, positions: [{ ...snapshot.positions[0]!, unrealizedPnl: 0 }] })
    expect(root.querySelector('.paper-positive, .paper-negative')).toBeNull()
    dispose?.()
    const orderRoot = await mount('orders', { ...snapshot, orders: [
      { ...orders[0]!, id: id('zero'), quantity: 0, filled: 0, type: 'stop', status: 'filled' },
      { ...orders[0]!, id: id('cancelled'), status: 'cancelled', filled: 4 },
    ] })
    select(orderRoot, 'type', 'stop')
    select(orderRoot, 'status', 'filled')
    expect(rowIds(orderRoot)).toEqual(['zero'])
    expect(orderRoot.querySelector('progress')?.value).toBe(0)
    click(orderRoot, 'reset')
    select(orderRoot, 'status', 'cancelled')
    expect(orderRoot.querySelector('progress')?.value).toBe(100)
    dispose?.()
    const riskRoot = await mount('risk', { ...snapshot, risk: [
      { ...snapshot.risk[0]!, id: id('risk-info'), severity: 'info', symbol: null },
      { ...snapshot.risk[0]!, id: id('risk-critical'), severity: 'critical' },
    ] })
    select(riskRoot, 'severity', 'info')
    expect(rowIds(riskRoot)).toEqual(['risk-info'])
    expect(riskRoot.querySelector('.paper-risk-info')?.textContent).toBe('提示')
    expect(riskRoot.querySelector('tbody')?.textContent).toContain('—')
    select(riskRoot, 'severity', 'critical')
    expect(riskRoot.querySelector('.paper-risk-critical')?.textContent).toBe('严重')
  })

  it('合约方向筛选也适用于持仓和成交，普通单元格点击保持当前记录', async () => {
    const root = await mount('positions', { ...snapshot, positions: [snapshot.positions[0]!,
      { ...snapshot.positions[0]!, id: id('coin-short'), product: 'coinm', side: 'short' },
      { ...snapshot.positions[0]!, id: id('usdm-short'), side: 'short' },
    ] })
    select(root, 'product', 'usdm')
    select(root, 'side', 'long')
    expect(rowIds(root)).toEqual(['position-1'])
    root.querySelector<HTMLElement>('tbody td')!.click()
    root.querySelector('tbody td')!.firstChild!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const unrelated = document.createElement('button')
    unrelated.dataset.paperAction = 'unrelated'
    root.querySelector('.paper-records')!.append(unrelated)
    unrelated.click()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    dispose?.()
    const tradeRoot = await mount('trades', { ...snapshot, closedTrades: [snapshot.closedTrades[0]!,
      { ...snapshot.closedTrades[0]!, id: id('usdm-long'), product: 'usdm', side: 'long' },
      { ...snapshot.closedTrades[0]!, id: id('coin-long'), side: 'long' },
    ] })
    select(tradeRoot, 'product', 'coinm')
    select(tradeRoot, 'side', 'short')
    expect(rowIds(tradeRoot)).toEqual(['closed-1'])
  })

  it('保存五类表格的可见字段、筛选与单位快照', async () => {
    const output = []
    for (const view of ['positions', 'orders', 'trades', 'ledger', 'risk'] as const) {
      const root = await mount(view)
      output.push({ view, filters: [...root.querySelectorAll('select')].map(control => ({ name: control.name,
        values: [...control.options].map(option => ({ value: option.value, label: option.textContent })) })),
      headers: [...root.querySelectorAll('thead th')].map(node => node.textContent),
      firstRow: [...root.querySelectorAll('tbody tr:first-child td')].map(node => node.textContent?.trim()),
      total: root.querySelector('.paper-record-count')?.textContent,
      pagination: root.querySelector('.paper-page-status')?.textContent })
      dispose?.()
    }
    expect(output).toMatchSnapshot()
  })
})
