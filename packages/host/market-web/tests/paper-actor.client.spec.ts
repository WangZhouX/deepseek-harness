// @vitest-environment jsdom
/** 成员地址按稳定来源身份隔离记录，并释放跨成员的旧读取。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import { paperUrl, parsePaperActorScope, parsePaperRoute } from '../src/web/paper-navigation.ts'
import { mountPaperRecords } from '../src/web/paper-records.ts'
import { mountPaperPage } from '../src/web/paper-page.ts'
import { mountMarketApplication } from '../src/web/router.ts'
import { emptyPaperSnapshot } from '../src/web/paper-session.ts'
import type { PaperActor, PaperRecordId, PaperSnapshot } from '../src/web/paper-types.ts'
import { paperActorName, renderPaperActor } from '../src/web/paper-ui.ts'

const first: PaperActor = { kind: 'agent', id: 'agent:first' as PaperActorId, name: 'eth' }
const second: PaperActor = { ...first, id: 'agent:second' as PaperActorId }
const recordId = (value: string): PaperRecordId => value as PaperRecordId
const position = { id: recordId('first-position'), product: 'usdm', symbol: 'SOLUSDT', side: 'long', quantity: 2,
  entryPrice: 10, markPrice: 11, unrealizedPnl: 2, margin: 2, leverage: 10, openedAt: 1, actor: first,
  takeProfit: null, stopLoss: null, quantityAsset: 'SOL', priceAsset: 'USDT', marginAsset: 'USDT', pnlAsset: 'USDT' } as const
const snapshot: PaperSnapshot = { ...emptyPaperSnapshot, positions: [position, { ...position, id: recordId('second-position'), actor: second }] }
let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.(); dispose = undefined; document.body.replaceChildren()
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers()
})
function root(): HTMLElement { const element = document.createElement('div'); document.body.append(element); return element }
function ids(element: HTMLElement): (string | null)[] { return [...element.querySelectorAll('[data-paper-id]')].filter(row => row.tagName === 'TR').map(row => row.getAttribute('data-paper-id')) }
function requestUrl(input: RequestInfo | URL | undefined): string {
  return input === undefined ? '' : typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
function decision(actor = first) {
  return { id: 'decision-1', requestId: 'request-1', roundId: 'round-1', symbol: 'SOLUSDT', action: 'hold', status: 'skipped',
    summary: '等待确认', reasoning: '真实判断', dataAt: 1, occurredAt: 2, actor, order: null }
}

describe('成员记录范围', () => {
  it('姓名缺失时不把UUID当正文，人工作为人工保留原名，真实名字和来源链接按文本转义', () => {
    const uuid = '019a1220-1111-2222-3333-123456789abc'
    for (const name of [first.id, uuid, 'session-uuid']) {
      const actor = { ...first, name, sessionId: 'session-uuid' }
      expect(paperActorName(actor)).toBe('未命名智能体')
      const element = root()
      element.innerHTML = renderPaperActor(actor)
      expect(element.textContent).toBe('智能体 · 未命名智能体')
      expect(element.querySelector('a')?.title).toContain(first.id)
    }
    const human = { ...first, kind: 'human', name: uuid } as const
    const element = root()
    element.innerHTML = renderPaperActor(human)
    expect(element.textContent).toBe('人工 · ' + uuid)
    expect(element.querySelector('a')).toBeNull()
    element.innerHTML = renderPaperActor({ ...first, name: '<img src=x onerror=alert(1)>' })
    expect(element.querySelector('img')).toBeNull()
    expect(element.textContent).toContain('<img src=x onerror=alert(1)>')
  })
  it('编码精确来源身份且只允许四个成员栏目，保留其他查询参数的栏目解析', () => {
    const actorId = 'agent:同名/&?=+'
    const hash = paperUrl('decisions', actorId)
    expect(hash).toBe('#/paper/decisions?actorId=agent%3A%E5%90%8C%E5%90%8D%2F%26%3F%3D%2B')
    expect(parsePaperActorScope(hash + '&from=market')).toBe(actorId)
    expect(parsePaperRoute(hash)).toBe('decisions')
    for (const view of ['positions', 'orders', 'trades'] as const) expect(parsePaperActorScope(paperUrl(view, actorId))).toBe(actorId)
    for (const hash of ['#/paper/ledger?actorId=x', '#/paper/overview?actorId=x', '#/paper/decisions?actorId=',
      '#/paper/orders?actorId=x&actorId=y', '#/paper/positions?actorId=%20x', '#/paper/trades?actorId=%0A']) expect(parsePaperActorScope(hash)).toBeNull()
  })

  it('同名成员的来源筛选使用不同ID，刷新改名仍保留选择', () => {
    const element = root()
    const handle = mountPaperRecords(element, 'positions', snapshot)
    dispose = handle.dispose
    const source = element.querySelector<HTMLSelectElement>('[name="source"]')!
    expect([...source.options].filter(option => option.textContent === '智能体 · ETH').map(option => option.value)).toEqual(['actor:agent:first', 'actor:agent:second'])
    source.value = 'actor:agent:first'
    source.dispatchEvent(new Event('change', { bubbles: true }))
    expect(ids(element)).toEqual(['first-position'])
    handle.update({ ...snapshot, positions: snapshot.positions.map(row => ({ ...row, actor: { ...row.actor, name: '改名成员' } })) })
    expect(source.value).toBe('actor:agent:first')
    expect(ids(element)).toEqual(['first-position'])
    expect(element.querySelector<HTMLAnchorElement>('tbody a[data-paper-actor]')?.getAttribute('href')).toBe('#/paper/decisions?actorId=agent%3Afirst')
  })

  it('成员持仓只匹配owner.id，重置与刷新始终保持范围并显示真实空态', () => {
    const element = root()
    const handle = mountPaperRecords(element, 'positions', snapshot, first.id)
    dispose = handle.dispose
    expect(ids(element)).toEqual(['first-position'])
    element.querySelector<HTMLButtonElement>('[data-paper-action="reset"]')!.click()
    expect(ids(element)).toEqual(['first-position'])
    handle.update({ ...snapshot, positions: [snapshot.positions[1]!] })
    expect(ids(element)).toEqual([])
    expect(element.textContent).toContain('该成员在当前快照窗口内暂无持仓')
    expect(element.querySelector<HTMLAnchorElement>('[data-paper-all-records]')?.getAttribute('href')).toBe('#/paper/positions')
  })

  it('已平仓按参与者ID匹配，委托只按负责人匹配，其他栏目继续显示共享账本', () => {
    const closed = { id: recordId('closed'), orderId: recordId('closing-order'), product: 'usdm', symbol: 'SOLUSDT', side: 'long',
      quantity: 2, entryPrice: 10, exitPrice: 11, amount: 22, fee: 0.02, realizedPnl: 2, netPnl: 1.98, openedAt: 1, closedAt: 2,
      actor: second, closeActor: first, actors: [second, first], quantityAsset: 'SOL', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', pnlAsset: 'USDT' } as const
    const order = { id: recordId('order'), product: 'usdm', symbol: 'SOLUSDT', side: 'long', type: 'limit', price: 10,
      quantity: 2, filled: 0, quantityAsset: 'SOL', status: 'new', createdAt: 1, actor: second, priceAsset: 'USDT' } as const
    const data = { ...snapshot, closedTrades: [closed, { ...closed, id: recordId('other-closed'), actors: [second] }], orders: [order],
      ledger: [{ id: recordId('shared-ledger'), type: 'initial', asset: 'USDT', amount: 100, balance: 100, occurredAt: 1, reference: '' } as const] }
    const element = root()
    let handle = mountPaperRecords(element, 'trades', data, first.id)
    expect(ids(element)).toEqual(['closed'])
    expect(element.textContent).toContain('不是独立账户')
    element.querySelector<HTMLButtonElement>('[data-paper-action="details"]')!.click()
    expect(element.querySelector('[role="dialog"] a[data-paper-actor]')?.getAttribute('href')).toBe(paperUrl('decisions', second.id))
    expect(element.querySelector('[role="dialog"] a[href*="return="]')?.getAttribute('href')).toContain(encodeURIComponent(paperUrl('trades', first.id)))
    handle.dispose()
    handle = mountPaperRecords(element, 'orders', data, first.id)
    expect(ids(element)).toEqual([])
    handle.dispose()
    handle = mountPaperRecords(element, 'ledger', data, first.id)
    expect(ids(element)).toEqual(['shared-ledger'])
    handle.dispose()
  })

  it('成员决策按URL首次精确读取，成员名来自真实决策并保持四栏目和全部入口', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => requestUrl(url).includes('decisions')
      ? Response.json({ records: [decision()], nextCursor: null }) : Response.json({ error: '账户暂不可用' }, { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    const element = root()
    history.replaceState(null, '', paperUrl('decisions', first.id))
    dispose = mountPaperPage(element, 'decisions', 5000)
    await vi.waitFor(() => { expect(element.querySelector('[data-decisions]')?.getAttribute('aria-busy')).toBe('false') })
    expect(requestUrl(fetcher.mock.calls[0]?.[0])).toContain('actorId=agent%3Afirst')
    expect(element.querySelector('h1')?.textContent).toContain('ETH')
    expect(element.querySelector('[data-paper-member]')?.textContent).toContain('共享模拟账户')
    for (const view of ['decisions', 'positions', 'orders', 'trades'] as const) expect(element.querySelector(`[data-paper-member] a[href="${paperUrl(view, first.id)}"]`)).not.toBeNull()
    expect(element.querySelector<HTMLAnchorElement>('[data-paper-all-records]')?.getAttribute('href')).toBe('#/paper/decisions')
    const input = element.querySelector<HTMLInputElement>('[name="actorId"]')!
    expect(input.type).toBe('hidden')
    input.value = second.id
    element.querySelector('[data-decisions-filters]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.advanceTimersByTimeAsync(5000)
    const requests = fetcher.mock.calls.filter(([url]) => requestUrl(url).includes('decisions'))
    expect(requests.every(([url]) => requestUrl(url).includes('actorId=agent%3Afirst'))).toBe(true)
    expect(element.querySelector('tbody')?.textContent).toContain('ETH')
    expect(element.querySelector('tbody')?.textContent).not.toContain(first.id)
  })

  it('持仓成员标题来自快照真实姓名，轮询保留scope与最近200条提示', async () => {
    vi.useFakeTimers()
    const data = { ...snapshot, meta: { revision: 1, asOf: 2, pricingStatus: 'fresh', historyLimit: 200, historyTruncated: true,
      policy: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, maxLeverage: 20, marginModel: 'simplified-cross', fundingSettlement: false,
        liquidation: false, limitFillModel: 'sampled-crossing' } } } as const
    const reader = vi.spyOn(await import('../src/web/paper-data.ts'), 'readPaperSnapshot').mockResolvedValue(data)
    const element = root()
    history.replaceState(null, '', paperUrl('positions', first.id))
    dispose = mountPaperPage(element, 'positions', 5000)
    await vi.waitFor(() => { expect(element.getAttribute('aria-busy')).toBe('false') })
    expect(element.querySelector('h1')?.textContent).toBe('ETH · 持仓列表')
    expect(ids(element)).toEqual(['first-position'])
    expect(element.querySelector('[data-paper-history]')?.textContent).toContain('最近 200 条')
    expect(element.querySelector('[data-paper-history]')?.textContent).toContain('不代表完整历史')
    reader.mockResolvedValue({ ...data, positions: data.positions.map(row => ({ ...row, actor: { ...row.actor, name: '更新成员' } })) })
    await vi.advanceTimersByTimeAsync(5000)
    expect(element.querySelector('h1')?.textContent).toBe('更新成员 · 持仓列表')
    expect(ids(element)).toEqual(['first-position'])
    expect(location.hash).toBe(paperUrl('positions', first.id))
    reader.mockRestore()
  })

  it('同栏目切换成员卸载旧页并取消旧快照和决策请求，无关query不重挂', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetcher)
    const element = root()
    history.replaceState(null, '', paperUrl('decisions', first.id))
    dispose = mountMarketApplication(element, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    await vi.dynamicImportSettled()
    const oldSignals = fetcher.mock.calls.map(([, options]) => options?.signal)
    expect(oldSignals).toHaveLength(2)
    history.pushState(null, '', paperUrl('decisions', second.id))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await vi.dynamicImportSettled()
    expect(oldSignals.every(signal => signal?.aborted)).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(requestUrl(fetcher.mock.calls[2]?.[0])).toContain('actorId=agent%3Asecond')
    history.pushState(null, '', paperUrl('decisions', second.id) + '&from=market')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await vi.dynamicImportSettled()
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it.each(['成功', '失败'])('成员A迟到%s响应不会覆盖成员B的姓名、记录或游标', async (outcome) => {
    let finishDecision!: (response: Response) => void
    let finishSnapshot!: (response: Response) => void
    let switched = false
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const source = requestUrl(url)
      if (!switched) return new Promise<Response>((resolve) => {
        if (source.includes('decisions')) finishDecision = resolve
        else finishSnapshot = resolve
      })
      return source.includes('decisions') ? Response.json({ records: [decision({ ...second, name: '成员乙' })], nextCursor: null })
        : Response.json({ error: '当前账户不可用' }, { status: 503 })
    })
    vi.stubGlobal('fetch', fetcher)
    const element = root()
    history.replaceState(null, '', paperUrl('decisions', first.id))
    dispose = mountMarketApplication(element, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    await vi.dynamicImportSettled()
    switched = true
    history.pushState(null, '', paperUrl('decisions', second.id))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await vi.dynamicImportSettled()
    await vi.waitFor(() => { expect(element.querySelector('[data-decisions]')?.getAttribute('aria-busy')).toBe('false') })
    finishDecision(outcome === '成功' ? Response.json({ records: [decision({ ...first, name: '成员甲' })], nextCursor: 'old-cursor' })
      : Response.json({ error: '旧决策失败' }, { status: 503 }))
    finishSnapshot(Response.json({ error: '旧账户失败' }, { status: 503 }))
    await vi.waitFor(() => {
      expect(element.querySelector('h1')?.textContent).toBe('成员乙 · 智能体决策')
      expect(element.querySelector('tbody')?.textContent).toContain('成员乙')
      expect(element.querySelector('tbody')?.textContent).not.toContain('成员甲')
      expect(element.querySelector('[data-decisions-pagination]')?.textContent).toBe('已加载当前查询的全部记录')
      expect(element.textContent).not.toContain('旧决策失败')
      expect(element.textContent).not.toContain('旧账户失败')
    })
  })
})
