// @vitest-environment jsdom
/** 模拟账户仅管理配置草稿，并显示快照中的账户资金与记录。 */
import type { PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountPaperAccount } from '../src/web/paper-account.ts'
import type { PaperAccountDraft, PaperRecordId, PaperSnapshot } from '../src/web/paper-types.ts'

const empty: PaperSnapshot = {
  meta: null, account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
}
const draft: PaperAccountDraft = { name: '练习账户', initialCapital: 10000, asset: 'USDC' }
const actor = { kind: 'human', name: '人工', id: 'human:web' as PaperActorId } as const
const snapshot: PaperSnapshot = { ...empty,
  account: { name: '账户甲', asset: 'USDC', initialCapital: 5000, balance: 0, equity: 4800, available: 4200,
    margin: 500, frozen: 100, unrealizedPnl: -200, realizedPnl: 50, fees: 4, funding: -1 },
  positions: [{ id: 'p1' as PaperRecordId, product: 'coinm', symbol: 'BTCUSD_PERP', side: 'short', quantity: 2,
    entryPrice: 60000, markPrice: 61000, unrealizedPnl: -0.01, margin: 0.02, leverage: 10, openedAt: 1700000000000,
    actor, takeProfit: null, stopLoss: null, quantityAsset: '张', priceAsset: 'USD', marginAsset: 'BTC', pnlAsset: 'BTC' }],
  orders: [{ id: 'o1' as PaperRecordId, product: 'usdm', symbol: 'ETHUSDT', side: 'long', type: 'limit', price: 3200,
    quantity: 2, filled: 1, quantityAsset: 'ETH', status: 'partial', createdAt: 1700000000000, actor, priceAsset: 'USDT' }],
  trades: [{ id: 't1' as PaperRecordId, orderId: 'o1' as PaperRecordId, product: 'usdm', symbol: 'ETHUSDT', side: 'long',
    price: 3200, quantity: 1, amount: 3200, fee: 1.28, occurredAt: 1700000000000, actor,
    quantityAsset: 'ETH', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT' }],
  closedTrades: [{ id: 'closed-1' as PaperRecordId, orderId: 'closed-order-1' as PaperRecordId, product: 'usdm', symbol: 'SOLUSDT', side: 'long',
    entryPrice: 100, exitPrice: 110, quantity: 1, amount: 110, fee: 0.105, realizedPnl: 10, netPnl: 9.895,
    openedAt: 1700000000000, closedAt: 1700000060000, actor, closeActor: actor, actors: [actor],
    quantityAsset: 'SOL', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', pnlAsset: 'USDT' }],
}
let root: HTMLElement
let dispose: (() => void) | undefined
let save: ReturnType<typeof vi.fn<(value: PaperAccountDraft | null) => void>>
const input = (name: keyof PaperAccountDraft) => root.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!
const click = (action: string) => { root.querySelector<HTMLButtonElement>(`[data-account-action="${action}"]`)!.click() }
const submit = () => root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
function fill(value = draft) {
  for (const [key, entry] of Object.entries(value)) input(key as keyof PaperAccountDraft).value = String(entry)
}
function mount(view: 'overview' | 'settings' = 'settings', data = empty, value: PaperAccountDraft | null = null) {
  dispose = mountPaperAccount(root, view, data, value, save, vi.fn(async () => {})).dispose
}
beforeEach(() => { root = document.createElement('div'); document.body.append(root); save = vi.fn() })
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); vi.restoreAllMocks() })

describe('账户草稿设置', () => {
  it('创建时保留输入并防止重复提交，失败后允许重试', async () => {
    let reject!: (error: Error) => void
    const create = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    const handle = mountPaperAccount(root, 'settings', empty, null, save, create)
    dispose = handle.dispose
    fill()
    input('name').focus()
    submit()
    submit()
    expect(create).toHaveBeenCalledExactlyOnceWith(draft)
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    expect(input('name').value).toBe(draft.name)
    reject(new Error('服务暂不可用'))
    await vi.waitFor(() => { expect(root.querySelector('[role="status"]')?.textContent).toContain('服务暂不可用') })
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
    expect(document.activeElement).toBe(input('name'))
  })

  it('新快照更新总览，设置刷新保留未提交输入与节点焦点', () => {
    const handle = mountPaperAccount(root, 'settings', empty, null, save, vi.fn(async () => {}))
    dispose = handle.dispose
    const name = input('name')
    name.value = '尚未提交'
    name.focus()
    handle.update(snapshot)
    expect(input('name')).toBe(name)
    expect(input('name').value).toBe('尚未提交')
    expect(document.activeElement).toBe(name)
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    dispose()
    const overview = mountPaperAccount(root, 'overview', empty, null, save, vi.fn(async () => {}))
    dispose = overview.dispose
    overview.update(snapshot)
    expect(root.querySelector('[data-account-metric="equity"]')?.textContent).toContain('4,800')
  })

  it('创建核实成功后显示已创建，服务刷新为空时恢复创建入口', async () => {
    const create = vi.fn(async () => { handle.update(snapshot) })
    const handle = mountPaperAccount(root, 'settings', empty, null, save, create)
    dispose = () => { handle.dispose() }
    fill()
    submit()
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建') })
    handle.update(empty)
    expect(root.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(false)
    handle.dispose()
    handle.update(snapshot)
    expect(root.children).toHaveLength(0)
  })

  it.each(['resolve', 'reject'] as const)('卸载后%s的创建结果不写回页面', async (outcome) => {
    let settle!: () => void
    const create = vi.fn(() => new Promise<void>((resolve, reject) => { settle = outcome === 'resolve' ? resolve : () => { reject(new Error('迟到错误')) } }))
    const handle = mountPaperAccount(root, 'settings', empty, null, save, create)
    dispose = () => { handle.dispose() }
    fill()
    submit()
    const status = root.querySelector('.paper-form-status')
    handle.dispose()
    settle()
    await Promise.resolve()
    await Promise.resolve()
    expect(status?.textContent).toBe('正在创建并核实账户，请稍候。')
  })

  it('非Error创建失败也显示中文状态并保留草稿', async () => {
    const handle = mountPaperAccount(root, 'settings', empty, null, save, async () => { throw '断线' })
    dispose = () => { handle.dispose() }
    fill()
    submit()
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('断线') })
    expect(input('name').value).toBe(draft.name)
  })

  it('总览刷新保留可用链接的焦点，卸载后更新静默', () => {
    const handle = mountPaperAccount(root, 'overview', snapshot, null, save, vi.fn(async () => {}))
    dispose = () => { handle.dispose() }
    root.querySelector<HTMLAnchorElement>('[data-account-settings]')?.focus()
    handle.update(snapshot)
    expect(document.activeElement).toBe(root.querySelector('[data-account-settings]'))
    root.querySelector<HTMLAnchorElement>('[data-account-contract]')?.focus()
    handle.update(empty)
    handle.dispose()
    handle.update(snapshot)
    expect(root.children).toHaveLength(0)
  })

  it('失败后的自动对账确认账户，更新创建状态', async () => {
    const handle = mountPaperAccount(root, 'settings', empty, null, save, vi.fn().mockRejectedValue(new Error('核实请求断线')))
    dispose = () => { handle.dispose() }
    fill()
    submit()
    await vi.waitFor(() => { expect(root.querySelector('.paper-form-status')?.textContent).toContain('核实请求断线') })
    handle.update(snapshot)
    expect(root.querySelector('.paper-form-status')?.textContent).toContain('模拟账户已创建')
  })

  it('总览刷新保留表格滚动区域节点、焦点与横向滚动', () => {
    const handle = mountPaperAccount(root, 'overview', snapshot, null, save, vi.fn(async () => {}))
    dispose = () => { handle.dispose() }
    const scroll = root.querySelector<HTMLElement>('[data-account-preview="positions"] .table-scroll')!
    scroll.scrollLeft = 70
    scroll.focus()
    handle.update({ ...snapshot, account: { ...snapshot.account!, equity: -200 } })
    expect(root.querySelector('[data-account-preview="positions"] .table-scroll')).toBe(scroll)
    expect(document.activeElement).toBe(scroll)
    expect(scroll.scrollLeft).toBe(70)
  })

  it('预览内容改变后合约链接按栏目回焦，合约消失时不跳到其他栏目', () => {
    const handle = mountPaperAccount(root, 'overview', snapshot, null, save, vi.fn(async () => {}))
    dispose = () => { handle.dispose() }
    const selector = '[data-account-preview="positions"] [data-account-contract]'
    root.querySelector<HTMLAnchorElement>(selector)!.focus()
    handle.update({ ...snapshot, positions: [{ ...snapshot.positions[0]!, unrealizedPnl: 20 }] })
    expect(document.activeElement).toBe(root.querySelector(selector))
    handle.update({ ...snapshot, positions: [{ ...snapshot.positions[0]!, symbol: 'ETHUSD_PERP' }] })
    expect(document.activeElement).not.toBe(root.querySelector(selector))
  })

  it('同一合约的多笔成交按记录编号保留链接焦点', () => {
    const trade = snapshot.closedTrades[0]!
    const data = { ...snapshot, closedTrades: [trade, { ...trade, id: 't2' as PaperRecordId, closedAt: trade.closedAt + 1 }] }
    const handle = mountPaperAccount(root, 'overview', data, null, save, vi.fn(async () => {}))
    dispose = () => { handle.dispose() }
    const links = root.querySelectorAll<HTMLAnchorElement>('[data-account-preview="trades"] [data-account-contract]')
    links[1]!.focus()
    handle.update({ ...data, closedTrades: data.closedTrades.map(row => ({ ...row, fee: 2 })) })
    expect(document.activeElement).toBe(root.querySelectorAll('[data-account-preview="trades"] [data-account-contract]')[1])
  })

  it('只填写名称、初始资金和结算币即可保存草稿，表单按此顺序排列', () => {
    mount()
    input('name').value = '  基本账户  '
    input('initialCapital').value = '10000'
    input('asset').value = 'USDC'
    submit()
    expect(save).toHaveBeenCalledExactlyOnceWith({ name: '基本账户', initialCapital: 10000, asset: 'USDC' })
    expect([...root.querySelectorAll('form [name]')].map(control => control.getAttribute('name'))).toEqual(['name', 'initialCapital', 'asset'])
  })

  it('初次填写只有占位示例，保存时逐项校验并保留输入与首项错误焦点', () => {
    mount()
    expect(root.textContent).toContain('尚未创建账户')
    expect(input('initialCapital').value).toBe('')
    expect(input('initialCapital').getAttribute('placeholder')).toBeTruthy()
    submit()
    expect(save).not.toHaveBeenCalled()
    expect(root.querySelectorAll('[aria-invalid="true"]')).toHaveLength(2)
    expect(document.activeElement).toBe(input('name'))
    fill({ ...draft, name: '   ', initialCapital: -1 })
    submit()
    expect(root.querySelectorAll('[aria-invalid="true"]')).toHaveLength(2)
    expect(input('initialCapital').value).toBe('-1')
    expect(root.textContent).toContain('请输入 1 至 40 个字符的账户名称')
    expect(root.textContent).toContain('初始资金须为有限且大于 0 的数值')
  })

  it('校验名称长度、非有限或零资金及币种，不丢失已填写内容', () => {
    mount()
    fill({ ...draft, name: '账'.repeat(41) })
    input('initialCapital').value = '1e309'
    input('asset').value = ''
    submit()
    expect(save).not.toHaveBeenCalled()
    expect(root.querySelectorAll('[aria-invalid="true"]')).toHaveLength(3)
    expect(input('name').value).toHaveLength(41)
    expect(root.textContent).toContain('请选择 USDT 或 USDC')
    fill({ ...draft, initialCapital: 0 })
    submit()
    expect(save).not.toHaveBeenCalled()
    expect(input('initialCapital').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input('initialCapital'))
    fill()
    submit()
    expect(save).toHaveBeenCalledExactlyOnceWith(draft)
    expect(root.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0)
  })

  it('创建前保留修剪后的草稿，只有服务快照可以改变资金', async () => {
    mount()
    fill({ ...draft, name: '  练习账户  ' })
    submit()
    expect(save).toHaveBeenLastCalledWith(draft)
    expect(input('name').value).toBe('练习账户')
    expect(root.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0)
    expect(root.querySelector('[role="status"]')?.textContent).toBe('正在创建并核实账户，请稍候。')
    expect(empty.account).toBeNull()
    await vi.waitFor(() => { expect(root.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(false) })
    input('asset').value = 'USDT'
    input('initialCapital').value = '20000'
    submit()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ initialCapital: 20000, asset: 'USDT' }))
  })

  it('恢复已有草稿，清空需确认；取消保留草稿与未保存输入并还原焦点', () => {
    mount('settings', empty, draft)
    expect(input('asset').value).toBe('USDC')
    expect(input('name').value).toBe(draft.name)
    input('name').value = '未保存编辑'
    const reset = root.querySelector<HTMLButtonElement>('[data-account-action="clear"]')!
    reset.focus()
    click('clear')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('不会修改账户资金、持仓或委托')
    document.querySelector<HTMLButtonElement>('[data-account-action="cancel-clear"]')!.click()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(reset)
    expect(save).not.toHaveBeenCalled()
    expect(input('name').value).toBe('未保存编辑')
    click('clear')
    document.querySelector<HTMLButtonElement>('[data-account-action="confirm-clear"]')!.click()
    expect(save).toHaveBeenCalledExactlyOnceWith(null)
    expect(input('initialCapital').value).toBe('')
    expect(input('name').value).toBe('')
    expect(root.querySelector('[role="status"]')?.textContent).toBe('配置草稿已清空，账户资金与交易记录未变更。')
    expect(document.activeElement).toBe(reset)
  })

  it('已有账户快照的资金不会成为初始资金，保存也不会改写快照', () => {
    mount('settings', snapshot, draft)
    expect(root.textContent).toContain('共享模拟账户已创建')
    fill({ ...draft, initialCapital: 99999 })
    submit()
    expect(save).not.toHaveBeenCalled()
    expect(snapshot.account?.initialCapital).toBe(5000)
  })

  it('按 Escape 取消清空后，脱离页面的确认按钮不再清空草稿', () => {
    mount('settings', empty, draft)
    const reset = root.querySelector<HTMLButtonElement>('[data-account-action="clear"]')!
    reset.focus()
    click('clear')
    const confirm = document.querySelector<HTMLButtonElement>('[data-account-action="confirm-clear"]')!
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.contains(document.activeElement)).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(reset)
    confirm.click()
    expect(save).not.toHaveBeenCalled()
    expect(input('name').value).toBe(draft.name)
  })

  it('接收名称边界和正小数资金，旧实例卸载保留新挂载', async () => {
    mount()
    expect(input('name').getAttribute('maxlength')).toBeNull()
    fill({ ...draft, name: ` ${'账'.repeat(40)} `, initialCapital: 0.001 })
    submit()
    expect(save).toHaveBeenLastCalledWith({ ...draft, name: '账'.repeat(40), initialCapital: 0.001 })
    await vi.waitFor(() => { expect(root.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(false) })
    input('name').value = '账'
    submit()
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ name: '账' }))
    const oldDispose = dispose!
    const next = mountPaperAccount(root, 'overview', empty, null, save, vi.fn(async () => {})).dispose
    oldDispose()
    oldDispose()
    expect(root.querySelector('.paper-account')).not.toBeNull()
    expect(root.querySelector('form')).toBeNull()
    dispose = next
  })

  it('不解析用户名称HTML，卸载关闭弹窗并解除保存和清空监听', () => {
    mount('settings', empty, { ...draft, name: '\"><img src=x onerror=alert(1)>' })
    expect(root.querySelector('img')).toBeNull()
    expect(input('name').value).toBe('\"><img src=x onerror=alert(1)>')
    fill()
    const form = root.querySelector('form')!
    click('clear')
    const confirm = document.querySelector<HTMLButtonElement>('[data-account-action="confirm-clear"]')!
    const other = document.createElement('p')
    root.append(other)
    dispose!()
    dispose!()
    expect(root.children).toHaveLength(1)
    expect(root.firstElementChild).toBe(other)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    confirm.click()
    expect(save).not.toHaveBeenCalled()
  })

  it('保存初始与有草稿的设置结构快照', () => {
    mount()
    expect(root.innerHTML).toMatchSnapshot('无账户配置')
    dispose!()
    mount('settings', empty, draft)
    expect(root.innerHTML).toMatchSnapshot('已保存配置草稿')
  })
})

describe('账户总览', () => {
  it('持仓与当前委托共用通栏页签，支持键盘并在轮询后保留选择、焦点与滚动', () => {
    const handle = mountPaperAccount(root, 'overview', snapshot, null, save, vi.fn(async () => {}))
    dispose = handle.dispose
    const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')]
    expect(tabs.map(tab => tab.textContent)).toEqual(['持仓（1）', '当前委托（1）'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    const positions = root.querySelector<HTMLElement>('[data-account-preview="positions"]')!
    const orders = root.querySelector<HTMLElement>('[data-account-preview="orders"]')!
    expect(positions.hidden).toBe(false)
    expect(orders.hidden).toBe(true)
    expect(positions.getAttribute('role')).toBe('tabpanel')
    expect(positions.getAttribute('aria-labelledby')).toBe(tabs[0]!.id)
    expect([...positions.querySelectorAll('th')].map(cell => cell.textContent)).toEqual([
      '合约', '方向', '数量', '开仓均价', '标记价格', '浮动盈亏', '保证金', '杠杆', '操作来源',
    ])
    expect(positions.querySelector('[data-paper-actor]')?.getAttribute('title')).toBe('人工 · 人工 · human:web')
    tabs[0]!.focus()
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(positions.hidden).toBe(true)
    expect(orders.hidden).toBe(false)
    expect(document.activeElement).toBe(tabs[1])
    const scroll = orders.querySelector<HTMLElement>('.table-scroll')!
    scroll.scrollLeft = 180
    scroll.focus()
    handle.update({ ...snapshot, orders: [{ ...snapshot.orders[0]!, filled: 1.5 },
      { ...snapshot.orders[0]!, id: 'o2' as PaperRecordId }] })
    expect(root.querySelectorAll('[role="tab"]')[1]).toBe(tabs[1])
    expect(tabs[1]!.textContent).toBe('当前委托（2）')
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(scroll)
    expect(scroll.scrollLeft).toBe(180)
    expect(orders.hidden).toBe(false)
    tabs[1]!.focus()
    tabs[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    tabs[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    tabs[1]!.click()
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  })

  it('近期记录只展示已结束的持仓与净盈亏，不包含原始开仓成交', () => {
    mount('overview', snapshot)
    const recent = root.querySelector('[data-account-preview="trades"]')!
    expect(recent.textContent).toContain('近期已平仓交易')
    expect(recent.textContent).toContain('净盈亏')
    expect(recent.textContent).toContain('SOLUSDT')
    expect(recent.textContent).not.toContain('ETHUSDT')
    expect(recent.querySelector('.paper-positive')?.textContent).toBe('9.895 USDT')
    dispose?.()
    mount('overview', { ...snapshot, closedTrades: [] })
    expect(root.querySelector('[data-account-preview="trades"]')?.textContent).toContain('暂无已平仓交易')
    expect(root.querySelector('[data-account-preview="trades"]')?.textContent).toContain('未结束的交易请在持仓列表查看')
  })

  it('无账户的资金使用破折号，草稿不被显示成已创建资金', () => {
    mount('overview', empty, draft)
    expect([...root.querySelectorAll('.paper-metrics dd')].every(item => item.textContent === '—')).toBe(true)
    expect(root.textContent).not.toContain('10,000')
    expect(root.textContent).toContain('草稿已保存，尚未创建账户')
    expect(root.textContent).toContain('暂无持仓')
    expect(root.textContent).toContain('暂无当前委托')
    expect(root.textContent).toContain('暂无已平仓交易')
    expect(root.querySelector('[data-account-settings]')?.getAttribute('href')).toBe('#/paper/settings')
    expect(root.querySelector('a[href="#/paper/overview"]')).not.toBeNull()
    expect(root.innerHTML).toMatchSnapshot('空账户总览与草稿')
  })

  it('展示真实零余额与各记录原有币种单位，行情链接返回总览', () => {
    mount('overview', snapshot)
    expect(root.querySelector('[data-account-metric="balance"]')?.textContent).toMatch(/^0(?:\.0+)? USDC$/)
    expect(root.querySelector('[data-account-preview="positions"]')?.textContent).toContain('BTC')
    expect(root.querySelector('[data-account-preview="positions"]')?.textContent).toContain('张')
    expect(root.querySelector('[data-account-preview="orders"]')?.textContent).toContain('ETH')
    expect(root.querySelector('[data-account-preview="trades"]')?.textContent).toContain('USDT')
    const url = root.querySelector<HTMLAnchorElement>('a[data-account-contract]')!.getAttribute('href')!
    expect(url).toContain('#/contract/coinm/BTCUSD_PERP?')
    expect(new URLSearchParams(url.split('?')[1]).get('return')).toBe('#/paper/overview')
    expect(root.innerHTML).toMatchSnapshot('有展示数据的总览')
  })

  it('盈亏与资金费按正负标记，零值与普通余额保留中性显示', () => {
    mount('overview', snapshot)
    expect(root.querySelector('[data-account-metric="unrealizedPnl"]')?.className).toBe('paper-negative')
    expect(root.querySelector('[data-account-metric="realizedPnl"]')?.className).toBe('paper-positive')
    expect(root.querySelector('[data-account-metric="funding"]')?.className).toBe('paper-negative')
    expect(root.querySelector('[data-account-metric="balance"]')?.className).toBe('')
    expect(root.querySelector('[data-account-preview="positions"] .paper-negative')?.textContent).toContain('BTC')
    dispose!()
    mount('overview', { ...snapshot, account: { ...snapshot.account!, unrealizedPnl: 0, realizedPnl: 0, funding: 0 },
      positions: [{ ...snapshot.positions[0]!, unrealizedPnl: 0.5 }] })
    expect(root.querySelector('[data-account-metric="unrealizedPnl"]')?.className).toBe('')
    expect(root.querySelector('[data-account-metric="realizedPnl"]')?.className).toBe('')
    expect(root.querySelector('[data-account-metric="funding"]')?.className).toBe('')
    expect(root.querySelector('[data-account-preview="positions"] .paper-positive')?.textContent).toContain('BTC')
  })

  it('只列当前委托，按时间展示最近五笔成交，并转义快照名称和合约', () => {
    const order = snapshot.orders[0]!
    const trade = snapshot.closedTrades[0]!
    const attack = '<img src=x onerror=alert(1)>'
    mount('overview', { ...snapshot, account: { ...snapshot.account!, name: attack },
      positions: [{ ...snapshot.positions[0]!, symbol: attack, side: 'long' }],
      orders: [{ ...order, status: 'filled' }, { ...order, status: 'cancelled' }, { ...order, status: 'new', price: null }],
      closedTrades: Array.from({ length: 7 }, (_, index) => ({ ...trade, symbol: `ETH${index}`, side: 'short', closedAt: 1700000000000 + index })) })
    expect(root.querySelector('img')).toBeNull()
    expect(root.textContent).toContain(attack)
    expect(root.querySelectorAll('[data-account-preview="orders"] tbody tr')).toHaveLength(1)
    expect(root.querySelector('[data-account-preview="orders"]')?.textContent).toContain('市价')
    expect(root.querySelectorAll('[data-account-preview="trades"] tbody tr')).toHaveLength(5)
    expect(root.querySelector('[data-account-preview="trades"] tbody tr')?.textContent).toContain('ETH6')
    expect(root.querySelector('[data-account-preview="trades"]')?.textContent).not.toContain('ETH0')
  })

  it('已有账户没有记录时保留具体空状态和所有栏目入口', () => {
    mount('overview', { ...empty, account: snapshot.account }, draft)
    expect(root.textContent).toContain('当前没有持仓')
    expect(root.textContent).toContain('当前没有待成交委托')
    expect(root.textContent).toContain('持仓全部平仓后展示交易结果')
    for (const view of ['positions', 'orders', 'trades']) expect(root.querySelector(`a[href="#/paper/${view}"]`)).not.toBeNull()
    expect(root.textContent).not.toContain('尚未创建账户')
    expect(root.textContent).toContain('账户已创建，资金与交易记录以服务账本为准')
  })
})
