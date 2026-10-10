// @vitest-environment jsdom
/** 加载真实浏览器入口，检查 Host 注入配置缺失时不会开始读取。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const config = { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80,
  analytics: { maxTrades: 100000, maxTradePages: 20, maxTradeWindowMs: 21600000, maxCells: 4000 } }
function injectIndicatorConfig(content: string): void {
  const meta = document.createElement('meta')
  meta.name = 'market-indicator-config'
  meta.content = content
  document.head.append(meta)
}

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); document.head.innerHTML = ''; document.body.innerHTML = ''; window.history.replaceState(null, '', '/') })
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('行情网页入口', () => {
  it('缺少页面根节点时明确拒绝启动', async () => {
    await expect(import('../src/web/index.ts')).rejects.toThrow('行情页面缺少根节点。')
  })

  it.each([undefined, 'invalid', '1000.5', '999'])('刷新周期缺失或无效时显示配置错误：%s', async (interval) => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    document.body.innerHTML = '<div id="app" aria-busy="true"></div>'
    if (interval !== undefined) {
      const meta = document.createElement('meta')
      meta.name = 'market-refresh-interval'
      meta.content = interval
      document.head.append(meta)
    }
    await import('../src/web/index.ts')
    expect(document.querySelector('#app')?.textContent).toContain('刷新配置缺失或无效')
    expect(document.querySelector('#app')?.getAttribute('aria-busy')).toBe('false')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('有效注入启动真实页面并从同源接口读取，离开页面后停止', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ contracts: [], sources: [], updatedAt: null, view: 'contracts', page: 1, pageSize: 50,
        total: 0, totalPages: 1, summary: { total: 0, up: 0, down: 0 },
        options: { products: [], categories: [], labels: [], contractTypes: [], marginAssets: [] } })))
    vi.stubGlobal('fetch', fetcher)
    document.head.innerHTML = '<meta name="market-refresh-interval" content="5000">'
    injectIndicatorConfig(JSON.stringify(config))
    document.body.innerHTML = '<div id="app"></div>'
    const router = await import('../src/web/router.ts')
    const mount = vi.spyOn(router, 'mountMarketApplication')
    await import('../src/web/index.ts')
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('h1')?.textContent).toBe('合约列表')
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('api/market/contracts?view=contracts&page=1&pageSize=50&sort=symbol&order=asc', expect.objectContaining({ cache: 'no-store' }))
    expect(mount).toHaveBeenCalledExactlyOnceWith(document.querySelector('#app'), 5000, config)
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, '{', '{}', JSON.stringify({ ...config, maxRegions: 0 })])(
    '指标资源缺失或无效时停止启动并展示中文错误：%s', async (content) => {
      const fetcher = vi.fn<typeof fetch>()
      vi.stubGlobal('fetch', fetcher)
      document.head.innerHTML = '<meta name="market-refresh-interval" content="5000">'
      if (content !== undefined) injectIndicatorConfig(content)
      document.body.innerHTML = '<div id="app" aria-busy="true"></div>'
      await import('../src/web/index.ts')
      expect(document.querySelector('#app')?.textContent).toContain('指标资源配置缺失或无效')
      expect(document.querySelector('#app')?.getAttribute('aria-busy')).toBe('false')
      expect(fetcher).not.toHaveBeenCalled()
    },
  )
})
