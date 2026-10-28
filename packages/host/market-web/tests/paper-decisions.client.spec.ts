// @vitest-environment jsdom
/** 决策账本独立读取、分页保留、真实委托状态与页面生命周期。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountPaperPage } from '../src/web/paper-page.ts'
import { parsePaperRoute } from '../src/web/paper-navigation.ts'

const actor = { kind: 'agent', id: 'agent:eth', name: 'ETH 分析员', agentId: 'eth', sessionId: 'session-1', callId: 'call-1', rootCallId: 'root-1' }
const start = new Date(2026, 8, 1, 8).getTime()
const order = { id: 'order-1', product: 'usdm', symbol: 'ETHUSDT', side: 'long', type: 'limit', price: '2500',
  quantity: '0.12500000', filled: '0', quantityAsset: 'ETH', status: 'new', createdAt: start,
  actor, priceAsset: 'USDT', effect: 'open' }
function decision(id = 'decision-2', occurredAt = start + 2) {
  return { id, requestId: `request-${id}`, roundId: 'round-1', symbol: 'ETHUSDT', action: 'hold', status: 'skipped',
    summary: '等待收盘确认', reasoning: '成交量不足，暂不增加风险。', dataAt: start, occurredAt, actor, order: null }
}
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
let dispose: (() => void) | undefined
function requestUrl(input: RequestInfo | URL): string { return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url }
beforeEach(() => {
  fetcher = vi.fn<typeof fetch>().mockImplementation(async url => requestUrl(url).includes('decisions')
    ? Response.json({ records: [], nextCursor: null }) : Response.json({ error: '账户账本暂不可用' }, { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  dispose?.(); dispose = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers()
})
function mount(): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  history.replaceState(null, '', '#/paper/decisions')
  expect(() => { dispose = mountPaperPage(root, 'decisions', 5000) }).not.toThrow()
  return root
}
function ledgerFetches() { return fetcher.mock.calls.filter(([url]) => requestUrl(url).includes('decisions')) }
async function settled(root: HTMLElement): Promise<void> {
  await vi.waitFor(() => { expect(root.querySelector('[data-decisions]')?.getAttribute('aria-busy')).toBe('false') })
}

describe('智能体决策页面', () => {
  it('支持独立地址，账户读取失败仍显示真实决策空态', async () => {
    expect(parsePaperRoute('#/paper/decisions')).toBe('decisions')
    const root = mount()
    await settled(root)
    expect(root.querySelector('h1')?.textContent).toBe('智能体决策')
    expect(root.querySelector<HTMLElement>('[data-paper-content]')?.hidden).toBe(false)
    expect(root.querySelector('[data-decisions]')?.textContent).toContain('暂无决策记录')
    expect(root.querySelector('[data-paper-message]')?.textContent).toContain('账户读取失败')
    expect(ledgerFetches()[0]?.[0]).toBe('api/paper/decisions?limit=50')
    expect(root.querySelector('.sidebar a[href="#/paper/decisions"]')?.getAttribute('aria-current')).toBe('page')
  })

  it('executed使用真实挂单状态，详情保留理由、来源ID和原始委托数量', async () => {
    const record = { ...decision(), action: 'open-long', status: 'executed', summary: '<img src=x onerror=alert(1)>',
      reasoning: '第一行\n<script>不执行</script>', orderId: order.id, order }
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json({ records: [record], nextCursor: null }) : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    const row = root.querySelector('tbody tr')!
    expect(row.textContent).toContain('委托待成交')
    expect(row.textContent).not.toContain('已成交')
    expect(row.querySelector('img')).toBeNull()
    row.querySelector<HTMLButtonElement>('button')!.click()
    const dialog = root.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('第一行\n<script>不执行</script>')
    expect(dialog.querySelector('script')).toBeNull()
    for (const value of ['round-1', 'agent:eth', 'session-1', 'call-1', 'root-1', 'order-1', '0.12500000 ETH']) {
      expect(dialog.textContent).toContain(value)
    }
    expect(dialog.querySelector('a[href="#/paper/orders"]')).not.toBeNull()
    expect(root.querySelector('[data-decisions]')?.textContent).toMatchSnapshot()
  })

  it('加载旧页后轮询合并新决策，保留已加载记录及旧页游标', async () => {
    vi.useFakeTimers()
    const responses = [
      { records: [decision()], nextCursor: 'older-1' },
      { records: [decision('decision-1', start + 1)], nextCursor: 'older-2' },
      { records: [decision('decision-3', start + 3), decision()], nextCursor: 'new-head-cursor' },
      { records: [decision('decision-1', start + 1)], nextCursor: 'older-2' },
    ]
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json(responses.shift() ?? { records: [], nextCursor: null }) : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(ledgerFetches()[1]?.[0]).toBe('api/paper/decisions?limit=50&cursor=older-1')
    await vi.advanceTimersByTimeAsync(5000)
    expect([...root.querySelectorAll('[data-decision-id]')].map(row => row.getAttribute('data-decision-id')))
      .toEqual(['decision-3', 'decision-2', 'decision-1'])
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(ledgerFetches()[3]?.[0]).toBe('api/paper/decisions?limit=50&cursor=new-head-cursor')
    expect(ledgerFetches()[4]?.[0]).toBe('api/paper/decisions?limit=50&cursor=older-2')
  })

  it('刷新串行重读已加载旧页，核实旧决策关联委托的后续成交', async () => {
    vi.useFakeTimers()
    let filled = false
    fetcher.mockImplementation(async (url) => {
      if (!requestUrl(url).includes('decisions')) return Response.json({ error: '暂不可用' }, { status: 503 })
      if (!requestUrl(url).includes('cursor=')) return Response.json({ records: [decision()], nextCursor: 'older' })
      return Response.json({ records: [{ ...decision('decision-1', start + 1), action: 'open-long', status: 'executed', orderId: order.id,
        order: { ...order, status: filled ? 'filled' : 'new', filled: filled ? order.quantity : '0' } }], nextCursor: null })
    })
    const root = mount()
    await settled(root)
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(root.querySelector('[data-decision-id="decision-1"]')?.textContent).toContain('委托待成交')
    filled = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('[data-decision-id="decision-1"]')?.textContent).toContain('委托已成交')
    expect(root.querySelector('[data-decision-id="decision-2"]')).not.toBeNull()
  })

  it('后台新增超过一页时刷新同样页数的连续窗口，较早记录可继续加载', async () => {
    vi.useFakeTimers()
    let latest = false
    const rows = (first: number, last: number) => Array.from({ length: first - last + 1 }, (_, index) => decision(`decision-${first - index}`, start + first - index))
    fetcher.mockImplementation(async (url) => {
      const source = requestUrl(url)
      if (!source.includes('decisions')) return Response.json({ error: '暂不可用' }, { status: 503 })
      if (source.includes('cursor=old-10')) return Response.json({ records: rows(10, 1), nextCursor: null })
      if (source.includes('cursor=bridge-70')) return Response.json({ records: rows(70, 21), nextCursor: 'bridge-20' })
      if (source.includes('cursor=bridge-20')) return Response.json({ records: rows(20, 1), nextCursor: null })
      return Response.json(latest ? { records: rows(120, 71), nextCursor: 'bridge-70' } : { records: rows(60, 11), nextCursor: 'old-10' })
    })
    const root = mount()
    await settled(root)
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(root.querySelectorAll('[data-decision-id]')).toHaveLength(60)
    latest = true
    await vi.advanceTimersByTimeAsync(5000)
    expect([...root.querySelectorAll('[data-decision-id]')].map(row => row.getAttribute('data-decision-id')))
      .toEqual(rows(120, 21).map(row => row.id))
    expect(root.querySelector<HTMLButtonElement>('[data-decisions-more]')?.disabled).toBe(false)
    expect(root.querySelector('[data-decisions-window]')?.textContent).toContain('最近 2 页')
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect([...root.querySelectorAll('[data-decision-id]')].map(row => row.getAttribute('data-decision-id')))
      .toEqual(rows(120, 1).map(row => row.id))
    expect(root.querySelector('[data-decisions-pagination]')?.textContent).toContain('全部记录')
  })

  it('只加载首页时新增一条不缓存旧尾部委托，加载更多核实其后续成交', async () => {
    vi.useFakeTimers()
    let latest = false
    const rows = (first: number, last: number) => Array.from({ length: first - last + 1 }, (_, index) => {
      const row = decision(`decision-${first - index}`, start + first - index)
      return row.id === 'decision-1' ? { ...row, action: 'open-long', status: 'executed', orderId: order.id,
        order: { ...order, status: latest ? 'filled' : 'new', filled: latest ? order.quantity : '0' } } : row
    })
    fetcher.mockImplementation(async (url) => {
      const source = requestUrl(url)
      if (!source.includes('decisions')) return Response.json({ error: '暂不可用' }, { status: 503 })
      if (source.includes('cursor=tail')) return Response.json({ records: rows(1, 1), nextCursor: null })
      return Response.json(latest ? { records: rows(51, 2), nextCursor: 'tail' } : { records: rows(50, 1), nextCursor: null })
    })
    const root = mount()
    await settled(root)
    expect(root.querySelector('[data-decision-id="decision-1"]')?.textContent).toContain('委托待成交')
    latest = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('[data-decision-id="decision-1"]')).toBeNull()
    expect(root.querySelectorAll('[data-decision-id]')).toHaveLength(50)
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(root.querySelector('[data-decision-id="decision-1"]')?.textContent).toContain('委托已成交')
  })

  it('相同时间的决策保持服务端顺序，不按随机编号重排', async () => {
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json({ records: [decision('a-newest'), decision('z-older')], nextCursor: null })
      : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    expect([...root.querySelectorAll('[data-decision-id]')].map(row => row.getAttribute('data-decision-id')))
      .toEqual(['a-newest', 'z-older'])
  })

  it('已打开详情随实际委托成交更新，开仓成交链接持仓页', async () => {
    vi.useFakeTimers()
    let filled = false
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json({ records: [{ ...decision(), action: 'open-long', status: 'executed', orderId: order.id,
        order: { ...order, status: filled ? 'filled' : 'new', filled: filled ? order.quantity : '0' } }], nextCursor: null })
      : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    root.querySelector<HTMLButtonElement>('[data-decision-detail]')!.click()
    const dialog = root.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('委托待成交')
    filled = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(dialog.textContent).toContain('委托已成交')
    expect(dialog.textContent).not.toContain('委托待成交')
    expect(dialog.textContent).toContain('实际已成交数量0.12500000 ETH')
    expect(dialog.querySelector('a[href="#/paper/positions"]')).not.toBeNull()
    expect(dialog.querySelector('a[href="#/paper/trades"]')).toBeNull()
  })

  it('连续手动刷新在当前请求结算后只发起一个后续请求', async () => {
    let finish!: (response: Response) => void
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? new Promise<Response>((resolve) => { finish = resolve }) : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    root.querySelector<HTMLButtonElement>('[data-decisions-refresh]')!.click()
    root.querySelector<HTMLButtonElement>('[data-decisions-refresh]')!.click()
    expect(ledgerFetches()).toHaveLength(1)
    finish(Response.json({ records: [decision()], nextCursor: null }))
    await vi.waitFor(() => { expect(ledgerFetches()).toHaveLength(2) })
    finish(Response.json({ records: [decision()], nextCursor: null }))
    await settled(root)
    expect(ledgerFetches()).toHaveLength(2)
  })

  it('筛选切换取消旧请求，旧结果不能覆盖新筛选', async () => {
    let finish!: (response: Response) => void
    fetcher.mockImplementation(async (url) => {
      if (!requestUrl(url).includes('decisions')) return Response.json({ error: '暂不可用' }, { status: 503 })
      if (requestUrl(url).includes('symbol=SOLUSDT')) return Response.json({ records: [], nextCursor: null })
      return new Promise<Response>((resolve) => { finish = resolve })
    })
    const root = mount()
    const previousSignal = ledgerFetches()[0]?.[1]?.signal
    root.querySelector<HTMLInputElement>('[name="symbol"]')!.value = 'SOLUSDT'
    root.querySelector('[data-decisions-filters]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(previousSignal?.aborted).toBe(true)
    finish(Response.json({ records: [decision()], nextCursor: 'old-cursor' }))
    await settled(root)
    expect(ledgerFetches()).toHaveLength(2)
    expect(root.querySelector('[data-decision-id]')).toBeNull()
    expect(root.querySelector('tbody')?.textContent).toContain('当前筛选下暂无决策记录')
  })

  it('刷新和分页失败保留成功记录，首次失败不能显示暂无决策', async () => {
    let failure = false
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? failure ? Response.json({ error: '决策存储不可用' }, { status: 503 }) : Response.json({ records: [decision()], nextCursor: 'older' })
      : Response.json({ error: '账户读取失败' }, { status: 503 }))
    const root = mount()
    await settled(root)
    failure = true
    root.querySelector<HTMLButtonElement>('[data-decisions-more]')!.click()
    await settled(root)
    expect(root.querySelector('[data-decisions-message]')?.textContent).toContain('已保留最后成功记录')
    expect(root.querySelector('[data-decision-id="decision-2"]')).not.toBeNull()
    dispose?.()
    const next = mount()
    await settled(next)
    expect(next.querySelector('[data-decisions]')?.textContent).toContain('尚未获得决策记录')
    expect(next.querySelector('tbody')?.textContent).not.toContain('暂无决策记录')
  })

  it('按合约和来源筛选时编码查询，成功后重新开始分页', async () => {
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json({ records: requestUrl(url).includes('symbol=SOLUSDT') ? [] : [decision()], nextCursor: 'old-cursor' })
      : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    root.querySelector<HTMLInputElement>('[name="symbol"]')!.value = ' solusdt '
    root.querySelector<HTMLInputElement>('[name="actorId"]')!.value = 'agent:sol&x=1'
    root.querySelector<HTMLInputElement>('[name="roundId"]')!.value = '轮次 2'
    root.querySelector('[data-decisions-filters]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settled(root)
    expect(ledgerFetches()[1]?.[0]).toBe('api/paper/decisions?limit=50&symbol=SOLUSDT&actorId=agent%3Asol%26x%3D1&roundId=%E8%BD%AE%E6%AC%A1+2')
    expect(root.querySelector('[data-decision-id]')).toBeNull()
    expect(root.querySelector('tbody')?.textContent).toContain('当前筛选下暂无决策记录')
  })

  it.each([
    { records: [ { ...decision(), status: 'executed', orderId: 'missing' } ], nextCursor: null },
    { records: [ { ...decision(), reasoning: 'x'.repeat(4001) } ], nextCursor: null },
    { records: [ { ...decision(), status: 'executed', orderId: order.id, order: { ...order, quantity: 1 } } ], nextCursor: null },
    { records: [ { ...decision(), status: 'executed', orderId: order.id, order: { ...order, status: 'partial' } } ], nextCursor: null },
    { records: [], nextCursor: 2 },
  ])('拒绝损坏决策响应，不把未核实委托当成交：%j', async (body) => {
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json(body) : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    await settled(root)
    expect(root.querySelector('[data-decisions-message]')?.textContent).toContain('决策响应格式错误')
    expect(root.querySelector('[data-decision-id]')).toBeNull()
  })

  it('隐藏、离开与卸载取消决策读取，迟到记录不发布，恢复后重新读取', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    let finish!: (response: Response) => void
    fetcher.mockImplementation(async url => requestUrl(url).includes('decisions')
      ? new Promise<Response>((resolve) => { finish = resolve }) : Response.json({ error: '暂不可用' }, { status: 503 }))
    const root = mount()
    const signal = ledgerFetches()[0]?.[1]?.signal
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(signal?.aborted).toBe(true)
    finish(Response.json({ records: [decision()], nextCursor: null }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('[data-decision-id]')).toBeNull()
    expect(ledgerFetches()).toHaveLength(1)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(ledgerFetches()).toHaveLength(2)
    const resumedSignal = ledgerFetches()[1]?.[1]?.signal
    dispose?.()
    expect(resumedSignal?.aborted).toBe(true)
    root.textContent = '随后页面'
    finish(Response.json({ records: [decision()], nextCursor: null }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.textContent).toBe('随后页面')
    expect(ledgerFetches()).toHaveLength(2)
  })
})
