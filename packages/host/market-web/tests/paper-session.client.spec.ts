// @vitest-environment jsdom
/** 草稿仅保留在当前网页模块会话，不创建账户或读写外部资源。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperAccountDraft } from '../src/web/paper-types.ts'

const draft: PaperAccountDraft = {
  name: '练习账户', initialCapital: 10000, asset: 'USDC',
}

beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('模拟账户草稿会话', () => {
  it('新会话没有草稿，空快照区分未创建账户与零值账户', async () => {
    const { getPaperSession, emptyPaperSnapshot } = await import('../src/web/paper-session.ts')
    expect(getPaperSession()).toEqual({ draft: null })
    expect(emptyPaperSnapshot).toEqual({
      meta: null,
      account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
    })
  })

  it('保存的草稿跨栏目重新导入保留，再次保存使用最新值', async () => {
    const first = await import('../src/web/paper-session.ts')
    first.savePaperDraft(draft)
    const nextRoute = await import('../src/web/paper-session.ts')
    expect(nextRoute.getPaperSession().draft).toEqual(draft)
    const changed = { ...draft, name: '新的练习账户', initialCapital: 20000 }
    nextRoute.savePaperDraft(changed)
    expect(first.getPaperSession().draft).toEqual(changed)
  })

  it('保存和清除草稿始终保留未创建账户的空快照', async () => {
    const { getPaperSession, savePaperDraft, emptyPaperSnapshot } = await import('../src/web/paper-session.ts')
    savePaperDraft(draft)
    expect(getPaperSession().draft).toEqual(draft)
    expect(emptyPaperSnapshot.account).toBeNull()
    expect(emptyPaperSnapshot.statistics).toBeNull()
    expect(emptyPaperSnapshot.positions).toEqual([])
    savePaperDraft(null)
    expect(getPaperSession().draft).toBeNull()
    expect(emptyPaperSnapshot.orders).toEqual([])
    expect(emptyPaperSnapshot.trades).toEqual([])
    expect(emptyPaperSnapshot.closedTrades).toEqual([])
    expect(emptyPaperSnapshot.ledger).toEqual([])
    expect(emptyPaperSnapshot.risk).toEqual([])
    expect(emptyPaperSnapshot.equity).toEqual([])
  })

  it('模块重新加载建立无草稿的新会话', async () => {
    const first = await import('../src/web/paper-session.ts')
    first.savePaperDraft(draft)
    expect(first.getPaperSession().draft).toEqual(draft)
    vi.resetModules()
    const reloaded = await import('../src/web/paper-session.ts')
    expect(reloaded.getPaperSession()).toEqual({ draft: null })
    expect(reloaded.emptyPaperSnapshot.account).toBeNull()
  })

  it('加载、读取、保存和清除均不接触浏览器存储或网络', async () => {
    const local = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('不允许访问本地存储') })
    const session = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('不允许访问会话存储') })
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const { getPaperSession, savePaperDraft } = await import('../src/web/paper-session.ts')
    expect(getPaperSession().draft).toBeNull()
    savePaperDraft(draft)
    expect(getPaperSession().draft).toEqual(draft)
    savePaperDraft(null)
    expect(getPaperSession().draft).toBeNull()
    expect(local).not.toHaveBeenCalled()
    expect(session).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
