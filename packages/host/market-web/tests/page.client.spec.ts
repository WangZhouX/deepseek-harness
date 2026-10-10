// @vitest-environment jsdom
/** 用真实 Host 查询响应检查分页页面；只模拟浏览器 HTTP。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketContract, MarketContractId, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import type { MarketPage } from '../src/protocol.ts'
import { parseMarketPageQuery, queryMarketPage } from '../src/query.ts'
import { mountMarketPage } from '../src/web/page.ts'
import { mountMarketApplication } from '../src/web/router.ts'

const original: MarketContract = {
  id: 'usdm:BTCUSDT' as MarketContractId, product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  category: 'COIN', labels: ['PoW', '<未知标签>'],
  ticker: { lastPrice: 65000, priceChangePercent: 2.5, highPrice: 66000, lowPrice: 63000,
    volume: { value: 12, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 780000, unit: 'USDT', kind: 'quote-asset' },
    baseVolume: null, closeTime: 1_700_000_000_000 },
}
const fixture: MarketSnapshot = {
  updatedAt: 1_700_000_000_000,
  sources: [
    { product: 'usdm', name: 'USDⓈ-M', status: 'ready', lastSuccessfulAt: 1_700_000_000_000, error: null },
    { product: 'coinm', name: 'COIN-M', status: 'error', lastSuccessfulAt: null, error: '来源连接失败。' },
  ],
  contracts: [original],
}
let dispose: (() => void) | undefined

beforeEach(() => { history.replaceState(null, '', location.pathname) })
afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.innerHTML = ''
  history.replaceState(null, '', location.pathname)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function flush(): Promise<void> { await vi.advanceTimersByTimeAsync(0) }
function rootElement(): HTMLElement {
  const root = document.createElement('main')
  document.body.append(root)
  return root
}
function element(root: HTMLElement, selector: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(selector)
  if (found === null) throw new Error('缺少页面元素：' + selector)
  return found
}
function button(root: HTMLElement, selector: string): HTMLButtonElement { return element(root, selector) as HTMLButtonElement }
function input(root: HTMLElement, selector: string): HTMLInputElement { return element(root, selector) as HTMLInputElement }
function dropdown(root: HTMLElement, selector: string): HTMLSelectElement { return element(root, selector) as HTMLSelectElement }
function anchor(root: HTMLElement, selector: string): HTMLAnchorElement { return element(root, selector) as HTMLAnchorElement }
function select(root: HTMLElement, id: string, value: string): void {
  const input = dropdown(root, '#market-' + id)
  input.value = value
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
function urlOf(input: string | URL | Request): URL {
  return new URL(input instanceof Request ? input.url : String(input), location.href)
}
function singlePage(snapshot: MarketSnapshot = fixture): MarketPage {
  return queryMarketPage(snapshot, parseMarketPageQuery(new URLSearchParams()))
}
function respond(value: unknown): Response { return new Response(JSON.stringify(value)) }
async function followLink(root: HTMLElement, view: string): Promise<void> {
  const link = anchor(root, 'aside a[data-view="' + view + '"]')
  expect(link.getAttribute('href')).toMatch(new RegExp('^#/' + view + '(?:\\?|$)'))
  link.click()
  await flush()
  // jsdom 将原生 hashchange 放在独立队列；显式派发浏览器的导航完成事件。
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await flush()
}
function symbols(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll('#market-rows .symbol')].map(node => node.textContent)
}
function largeSnapshot(): MarketSnapshot {
  return { ...fixture, sources: fixture.sources.map(source => ({ ...source, status: 'ready', error: null, lastSuccessfulAt: fixture.updatedAt })),
    contracts: Array.from({ length: 123 }, (_value, index): MarketContract => {
      const product = index % 3 === 0 ? 'coinm' : 'usdm'
      const symbol = 'ASSET' + String(index).padStart(3, '0') + (product === 'coinm' ? 'USD_PERP' : 'USDT')
      return {
        ...original, id: (product + ':' + symbol) as MarketContractId, product, symbol, pair: symbol,
        quoteAsset: product === 'coinm' ? 'USD' : 'USDT', marginAsset: product === 'coinm' ? 'BTC' : 'USDT',
        category: index === 122 ? 'NEW_CATEGORY' : index % 2 === 0 ? 'COIN' : 'FX',
        labels: [index === 122 ? '仅后页标签' : index % 2 === 0 ? 'PoW' : 'DeFi'],
        contractType: index % 5 === 0 ? 'NEXT_QUARTER' : 'PERPETUAL',
        ticker: index === 122 ? null : { ...original.ticker!, lastPrice: index + 1,
          priceChangePercent: index === 121 ? null : index < 40 ? index - 40 : index === 40 ? 0 : index },
      }
    }) }
}
function serve(snapshot: MarketSnapshot | (() => MarketSnapshot) = fixture) {
  const pages: MarketPage[] = []
  const sizes: number[] = []
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const query = parseMarketPageQuery(urlOf(input).searchParams)
    const page = queryMarketPage(typeof snapshot === 'function' ? snapshot() : snapshot, query)
    pages.push(page)
    const json = JSON.stringify(page)
    sizes.push(new TextEncoder().encode(json).byteLength)
    return new Response(json)
  })
  vi.stubGlobal('fetch', fetcher)
  return { fetcher, pages, sizes }
}

describe('中文分页行情页面', () => {
  it.each(['#/paper/positions', '#/contract/usdm/BTCUSDT', '#/losers?page=2'])('原生hashchange尚在队列时成功响应不能抢回已离开的地址：%s', async (hash) => {
    history.replaceState(null, '', '#/contracts?page=2&search=BTC')
    let finish!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketApplication(root, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    const signal = fetcher.mock.calls[0]?.[1]?.signal
    const before = root.innerHTML
    const changed = new Promise<void>((resolve) => { window.addEventListener('hashchange', () => { resolve() }, { once: true }) })
    location.hash = hash
    finish(respond(singlePage()))
    // 只结算响应微任务；原生 hashchange 仍在浏览器任务队列中。
    for (let step = 0; step < 20; ++step) await Promise.resolve()
    expect(location.hash).toBe(hash)
    expect(root.innerHTML).toBe(before)
    await changed
    expect(signal?.aborted).toBe(true)
    dispose()
    dispose = undefined
    await vi.dynamicImportSettled()
  })

  it.each(['#/paper/positions', '#/contract/usdm/BTCUSDT', '#/losers?page=2'])('原生hashchange尚在队列时失败响应不能发布旧列表错误：%s', async (hash) => {
    let fail!: (error: Error) => void
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketApplication(root, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    const before = root.innerHTML
    const changed = new Promise<void>((resolve) => { window.addEventListener('hashchange', () => { resolve() }, { once: true }) })
    location.hash = hash
    fail(new Error('离开页面时请求失败'))
    for (let step = 0; step < 20; ++step) await Promise.resolve()
    expect(location.hash).toBe(hash)
    expect(root.innerHTML).toBe(before)
    await changed
    dispose()
    dispose = undefined
    await vi.dynamicImportSettled()
  })

  it.each(['#/paper/positions', '#/contract/usdm/BTCUSDT', '#/losers?page=2'])('原生hashchange尚在队列时搜索防抖不能导航回列表：%s', async (hash) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}))
    vi.stubGlobal('fetch', fetcher)
    const scheduled = vi.spyOn(globalThis, 'setTimeout')
    const root = rootElement()
    dispose = mountMarketApplication(root, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const callback = scheduled.mock.calls.find(([, delay]) => delay === 250)?.[0]
    if (typeof callback !== 'function') throw new Error('缺少搜索防抖回调。')
    const before = root.innerHTML
    const changed = new Promise<void>((resolve) => { window.addEventListener('hashchange', () => { resolve() }, { once: true }) })
    location.hash = hash
    callback()
    expect(location.hash).toBe(hash)
    expect(root.innerHTML).toBe(before)
    expect(fetcher).toHaveBeenCalledOnce()
    await changed
    dispose()
    dispose = undefined
    await vi.dynamicImportSettled()
  })

  it('非默认列表参数按解析后的查询归属发布，仍规范化地址并校正超出末页的页码', async () => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/contracts?search=ASSET&pageSize=20&page=0999&order=desc&sort=price')
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    expect(fetcher).toHaveBeenCalledOnce()
    expect(location.hash).toBe('#/contracts?page=7&pageSize=20&sort=price&order=desc&search=ASSET')
    expect(input(root, '#market-page').value).toBe('7')
    expect(symbols(root)).toHaveLength(3)
    expect(element(root, '#market-notice').hidden).toBe(true)
  })

  it.each(['#/paper', '#/paper/', '#/paper/positions?from=market'])('模拟交易地址不被列表筛选监听器改写：%s', async (hash) => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/gainers?search=BTC')
    const { fetcher } = serve()
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    history.replaceState(null, '', hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush()
    expect(location.hash).toBe(hash)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('离开行情列表进入模拟交易时取消搜索、轮询和请求，迟到响应不能覆盖新页面', async () => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/contracts?page=2&search=BTC')
    let finish!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>().mockImplementation(url => new Promise((resolve) => {
      if (typeof url === 'string' && url.startsWith('api/market/')) finish = resolve
    }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketApplication(root, 5000, { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 })
    const signal = fetcher.mock.calls[0]?.[1]?.signal
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    history.replaceState(null, '', '#/paper/positions')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(signal?.aborted).toBe(true)
    await vi.dynamicImportSettled()
    const before = root.innerHTML
    finish(respond(singlePage()))
    await vi.advanceTimersByTimeAsync(15_000)
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(fetcher.mock.calls.filter(([url]) => typeof url === 'string' && url.startsWith('api/market/'))).toHaveLength(1)
    expect(fetcher.mock.calls.filter(([url]) => url === 'api/paper/snapshot')).toHaveLength(1)
    expect(location.hash).toBe('#/paper/positions')
    expect(root.innerHTML).toBe(before)
  })

  it('主导航提供独立模拟交易入口，行情列表不能拦截其点击', async () => {
    vi.useFakeTimers()
    const { fetcher } = serve()
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const links = [...root.querySelectorAll<HTMLAnchorElement>('.top-nav a')]
    expect(links.map(link => link.textContent)).toEqual(['数据', '排行', '模拟交易'])
    const paper = links[2]!
    expect(paper.getAttribute('href')).toBe('#/paper/overview')
    expect(paper.dataset.view).toBeUndefined()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    // 直接派发事件以检查拥有者是否拦截，原生地址变化交由浏览器执行。
    paper.addEventListener('click', () => { expect(event.defaultPrevented).toBe(false); event.preventDefault() }, { once: true })
    paper.dispatchEvent(event)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('完整合约链接保留列表页码，详情地址不会被列表监听重写', async () => {
    vi.useFakeTimers()
    serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    button(root, '#market-next').click()
    await flush()
    const hash = anchor(root, 'tbody .contract-link').getAttribute('href')!
    const query = new URLSearchParams(hash.split('?')[1])
    expect(hash).toMatch(/^#\/contract\/(usdm|coinm)\/ASSET/)
    expect(query.get('return')).toBe('#/contracts?page=2')
    history.replaceState(null, '', hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush()
    expect(location.hash).toBe(hash)
    expect(element(root, '#market-page').getAttribute('max')).toBe('3')
  })
  it('首次读取分页接口，显示真实导航、来源、单位与九列行情', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => respond(singlePage()))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    expect(root.textContent).toContain('正在读取行情')
    await flush()
    const request = urlOf(fetcher.mock.calls[0]![0])
    expect(request.pathname).toBe('/api/market/contracts')
    expect(Object.fromEntries(request.searchParams)).toMatchObject({ view: 'contracts', page: '1', pageSize: '50', sort: 'symbol', order: 'asc' })
    expect(root.querySelectorAll('#market-rows tr')).toHaveLength(1)
    expect(element(root, '#market-rows').textContent).toContain('780,000 USDT')
    expect(root.textContent).toContain('来源连接失败。')
    expect(root.querySelectorAll('未知标签')).toHaveLength(0)
    expect(anchor(root, 'aside a[data-view="contracts"]').getAttribute('aria-current')).toBe('page')
    expect(anchor(root, 'aside a[data-view="gainers"]').textContent).toContain('涨幅榜')
    expect(anchor(root, 'aside a[data-view="losers"]').textContent).toContain('跌幅榜')
    expect(root.querySelectorAll('.rank-heading')).toHaveLength(0)
    expect(root.querySelectorAll('th')).toHaveLength(9)
    expect({
      heading: root.querySelector('h1')?.textContent,
      topNavigation: [...root.querySelectorAll('.top-nav a')].map(node => ({ href: node.getAttribute('href'), title: node.textContent, current: node.getAttribute('aria-current') })),
      navigation: [...root.querySelectorAll('aside a[data-view]')].map(node => ({ href: node.getAttribute('href'), title: node.textContent, current: node.getAttribute('aria-current') })),
      sources: [...root.querySelectorAll('.source-name')].map(node => node.textContent),
      status: [...root.querySelectorAll('.source .badge')].map(node => node.textContent),
      columns: [...root.querySelectorAll('th')].map(node => node.textContent),
      row: root.querySelector('tbody tr')?.textContent?.replace(/\s+/g, ' ').trim(),
      notes: [...root.querySelectorAll('.note')].map(node => node.textContent),
    }).toMatchSnapshot()
  })

  it('没有浏览器窗口的文档不能启动行情轮询', () => {
    const documentWithoutWindow = document.implementation.createHTMLDocument('离线文档')
    expect(() => mountMarketPage(documentWithoutWindow.body, 5000)).toThrow('行情页面缺少浏览器窗口。')
  })

  it('同一查询刷新失败保留旧行并提示过期，重试成功清除错误', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => respond(singlePage()))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    fetcher.mockRejectedValueOnce(new Error('模拟断线'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.textContent).toContain('当前保留上次读取的行情')
    expect(element(root, '#market-rows').textContent).toContain('BTCUSDT')
    button(root, '#market-retry').click()
    await flush()
    expect(root.textContent).not.toContain('行情连接失败')
    expect(element(root, '#market-rows').textContent).toContain('BTCUSDT')
  })

  it('新查询读取失败时清除前一页行，不能把旧查询当成筛选结果', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => respond(singlePage()))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    fetcher.mockRejectedValueOnce(new Error('新查询断线'))
    select(root, 'product', 'coinm')
    await flush()
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('product')).toBe('coinm')
    expect(element(root, '#market-rows').textContent).not.toContain('BTCUSDT')
    expect(root.textContent).toContain('尚无可用行情')
    expect(root.textContent).not.toContain('当前保留上次读取的行情')
  })

  it('首次HTTP失败和非法JSON显示错误，重试空页后清除诊断', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('暂不可用', { status: 503 }))
      .mockResolvedValueOnce(respond({ contracts: '损坏响应' }))
      .mockResolvedValueOnce(respond(singlePage({ contracts: [], sources: [], updatedAt: null })))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    expect(root.getAttribute('aria-busy')).toBe('false')
    expect(root.textContent).toContain('尚无可用行情')
    expect(root.textContent).not.toContain('当前保留上次读取的行情')
    button(root, '#market-retry').click()
    await flush()
    expect(root.textContent).toContain('行情连接失败')
    button(root, '#market-retry').click()
    await flush()
    expect(root.textContent).not.toContain('行情连接失败')
    expect(root.textContent).toContain('尚未收到来源状态')
    expect(element(root, '#market-rows').textContent).toContain('来源尚无可展示的合约')
    expect(element(root, '#market-notice').hasAttribute('hidden')).toBe(true)
  })

  it.each([
    ['error', '不可用', '尚无可用行情'],
    ['loading', '读取中', '正在读取行情'],
    ['disabled', '未启用', '来源尚无可展示的合约'],
    ['ready', '正常', '来源尚无可展示的合约'],
    ['stale', '数据过期', '来源尚无可展示的合约'],
  ] as const)('空市场区分来源%s并显示对应状态', async (status, label, tableMessage) => {
    vi.useFakeTimers()
    const empty: MarketSnapshot = { contracts: [], updatedAt: null,
      sources: [{ ...fixture.sources[0]!, status, lastSuccessfulAt: null, error: null }] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => respond(singlePage(empty))))
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    expect(element(root, '.source .badge').textContent).toBe(label)
    expect(element(root, '#market-rows').textContent).toContain(tableMessage)
    expect(button(root, '#market-prev').disabled).toBe(true)
    expect(button(root, '#market-next').disabled).toBe(true)
    expect(input(root, '#market-page').value).toBe('1')
  })

  it('张数与币数量保留原单位，零和缺失报价及未知标签安全显示', async () => {
    vi.useFakeTimers()
    const mixed: MarketSnapshot = { ...fixture, sources: fixture.sources.map(source => ({ ...source, status: 'ready', error: null })),
      contracts: [
        original,
        { ...original, id: 'coinm:BTCUSD_PERP' as MarketContractId, product: 'coinm', symbol: 'BTCUSD_PERP',
          quoteAsset: 'USD', marginAsset: 'BTC', category: null, labels: ['PoW'],
          ticker: { ...original.ticker!, priceChangePercent: -7, volume: { value: 1000, unit: 'contract', kind: 'contracts' },
            quoteVolume: null, baseVolume: { value: 1.5, unit: 'BTC', kind: 'base-asset' } } },
        { ...original, id: 'usdm:ZEROUSDT' as MarketContractId, symbol: 'ZEROUSDT', category: null, labels: [],
          ticker: { ...original.ticker!, priceChangePercent: 0, quoteVolume: null } },
        { ...original, id: 'usdm:MISSINGUSDT' as MarketContractId, symbol: 'MISSINGUSDT', ticker: null },
        { ...original, id: 'usdm:NULLUSDT' as MarketContractId, symbol: 'NULLUSDT', category: '__proto__', contractType: 'constructor',
          ticker: { ...original.ticker!, lastPrice: null, priceChangePercent: null,
            volume: null, quoteVolume: null, highPrice: null, lowPrice: null } },
      ] }
    const page = singlePage(mixed)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => respond({ ...page, summary: { total: 5, up: 1, down: 1 } })))
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const coinRow = [...root.querySelectorAll('#market-rows tr')].find(row => row.textContent?.includes('BTCUSD_PERP'))
    expect(coinRow?.textContent).toContain('1,000 张')
    expect(coinRow?.textContent).toContain('1.5 BTC')
    expect(coinRow?.textContent).toContain('-7.00%')
    const zeroRow = [...root.querySelectorAll('#market-rows tr')].find(row => row.textContent?.includes('ZEROUSDT'))
    expect(zeroRow?.textContent).toContain('0.00%')
    expect(zeroRow?.textContent).toContain('12 BTC')
    expect(element(root, '#market-rows').textContent).toContain('未分类')
    expect(element(root, '#market-rows').textContent).toContain('__proto__')
    expect(element(root, '#market-rows').textContent).toContain('constructor')
    expect(root.textContent).not.toContain('[object Object]')
    expect(root.textContent).not.toContain('[native code]')
    expect(element(root, '#market-up').textContent).toBe('1')
    expect(element(root, '#market-down').textContent).toBe('1')
  })

  it('后台及前进后退缓存暂停读取，销毁同时清理事件、轮询与搜索防抖', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => respond(singlePage()))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).not.toHaveBeenCalled()
    history.replaceState(null, '', '#/gainers')
    window.dispatchEvent(new Event('hashchange'))
    await flush()
    expect(fetcher).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pageshow'))
    expect(fetcher).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pageshow'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    button(root, '#market-pause').click()
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    button(root, '#market-pause').click()
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    dispose()
    dispose = undefined
    history.replaceState(null, '', '#/losers?page=2')
    window.dispatchEvent(new Event('hashchange'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('恢复开关遇到隐藏页面时等待页面重新可见，避免后台读取', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    button(root, '#market-pause').click()
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    button(root, '#market-pause').click()
    window.dispatchEvent(new Event('pageshow'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('hash前进后退切换完整页面并更新标题及当前导航', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => respond({
      ...singlePage(), view: urlOf(input).searchParams.get('view') ?? 'contracts',
    }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    await followLink(root, 'gainers')
    expect(location.hash).toContain('/gainers')
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('view')).toBe('gainers')
    expect(element(root, 'h1').textContent).toContain('涨幅榜')
    expect(element(root, 'aside a[data-view="gainers"]').getAttribute('aria-current')).toBe('page')
    expect(element(root, 'aside a[data-view="contracts"]').hasAttribute('aria-current')).toBe(false)
    history.replaceState(null, '', '#/losers?page=1&pageSize=20')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush()
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('view')).toBe('losers')
    expect(element(root, 'h1').textContent).toContain('跌幅榜')
    expect(dropdown(root, '#market-page-size').value).toBe('20')
    history.replaceState(null, '', '#/contracts')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush()
    expect(element(root, 'h1').textContent).toContain('合约')
    expect(element(root, 'aside a[data-view="contracts"]').getAttribute('aria-current')).toBe('page')
  })

  it('暂停只阻止自动轮询，用户导航与重试仍各读取一次', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => respond({
      ...singlePage(), view: urlOf(input).searchParams.get('view') ?? 'contracts',
    }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    button(root, '#market-pause').click()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockRejectedValueOnce(new Error('导航时模拟断线'))
    await followLink(root, 'gainers')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(element(root, '#market-notice').textContent).toContain('已暂停自动刷新')
    button(root, '#market-retry').click()
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('暂停期间用户翻页读取一次新页，之后继续保持暂停', async () => {
    vi.useFakeTimers()
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const first = symbols(root)
    button(root, '#market-pause').click()
    button(root, '#market-next').click()
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(symbols(root)).toHaveLength(50)
    expect(symbols(root).some(symbol => first.includes(symbol))).toBe(false)
    expect(element(root, '#market-notice').textContent).toContain('已暂停自动刷新')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('查询改变会取消在途请求，忽略仍然迟到的旧页', async () => {
    vi.useFakeTimers()
    let finishOld!: (response: Response) => void
    const newer: MarketSnapshot = { ...fixture, contracts: [{ ...original, symbol: 'NEWPAGEUSDT', id: 'usdm:NEWPAGEUSDT' as MarketContractId }] }
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
      .mockImplementation(async () => respond({ ...singlePage(newer), view: 'gainers' }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    const oldSignal = fetcher.mock.calls[0]?.[1]?.signal
    history.replaceState(null, '', '#/gainers')
    window.dispatchEvent(new Event('hashchange'))
    await flush()
    expect(oldSignal?.aborted).toBe(true)
    finishOld(respond(singlePage()))
    await flush()
    expect(element(root, '#market-rows').textContent).not.toContain('BTCUSDT')
    expect(element(root, '#market-rows').textContent).toContain('NEWPAGEUSDT')
    expect(element(root, 'h1').textContent).toContain('涨幅榜')
  })

  it('销毁取消在途页请求，迟到结果不再修改DOM', async () => {
    vi.useFakeTimers()
    let finish!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    const signal = fetcher.mock.calls[0]?.[1]?.signal
    const before = root.innerHTML
    dispose()
    dispose = undefined
    expect(signal?.aborted).toBe(true)
    finish(respond(singlePage()))
    await flush()
    expect(root.innerHTML).toBe(before)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('分页只接收当前50条，翻至末页无重复且全市场统计不随页变', async () => {
    vi.useFakeTimers()
    const all = largeSnapshot()
    const { fetcher, pages, sizes } = serve(all)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    expect(symbols(root)).toHaveLength(50)
    expect(pages[0]?.contracts).toHaveLength(50)
    expect(element(root, '#market-total').textContent).toBe('123')
    expect(element(root, '#market-up').textContent).toBe('80')
    expect(element(root, '#market-down').textContent).toBe('40')
    expect([...dropdown(root, '#market-category').options].map(option => option.value)).toContain('NEW_CATEGORY')
    expect([...dropdown(root, '#market-label').options].map(option => option.value)).toContain('仅后页标签')
    expect(button(root, '#market-prev').disabled).toBe(true)
    expect(sizes[0]).toBeLessThan(new TextEncoder().encode(JSON.stringify(all)).byteLength / 2)
    const seen = [...symbols(root)]
    button(root, '#market-next').click()
    await flush()
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('page')).toBe('2')
    expect(new URLSearchParams(location.hash.split('?')[1]).get('page')).toBe('2')
    expect(input(root, '#market-page').value).toBe('2')
    expect(element(root, '#market-rows tr td').textContent).toBe('51')
    seen.push(...symbols(root))
    button(root, '#market-next').click()
    await flush()
    expect(symbols(root)).toHaveLength(23)
    expect(button(root, '#market-next').disabled).toBe(true)
    seen.push(...symbols(root))
    expect(seen).toHaveLength(123)
    expect(new Set(seen).size).toBe(123)
    expect(element(root, '#market-total').textContent).toBe('123')
    expect(fetcher.mock.calls.every(([input, init]) => urlOf(input).pathname === '/api/market/contracts' && init?.body === undefined)).toBe(true)
  })

  it('完整涨跌榜按全量数据排序，超过十条和一页仍能继续浏览', async () => {
    vi.useFakeTimers()
    const all = largeSnapshot()
    const { pages } = serve(all)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const firstContracts = symbols(root)
    await followLink(root, 'gainers')
    expect(symbols(root)).toHaveLength(50)
    expect(symbols(root)[0]).toBe(all.contracts[120]?.symbol)
    expect(firstContracts).not.toContain(symbols(root)[0])
    expect(pages.at(-1)?.total).toBe(80)
    expect(pages.at(-1)?.contracts.every(row => (row.ticker?.priceChangePercent ?? 0) > 0)).toBe(true)
    const gainers = [...symbols(root)]
    button(root, '#market-next').click()
    await flush()
    expect(symbols(root)).toHaveLength(30)
    gainers.push(...symbols(root))
    expect(new Set(gainers).size).toBe(80)
    expect(symbols(root).at(-1)).toBe(all.contracts[41]?.symbol)
    await followLink(root, 'losers')
    expect(symbols(root)).toHaveLength(40)
    expect(symbols(root)[0]).toBe(all.contracts[0]?.symbol)
    expect(pages.at(-1)?.total).toBe(40)
    expect(pages.at(-1)?.contracts.every(row => (row.ticker?.priceChangePercent ?? 0) < 0)).toBe(true)
    expect(element(root, '#market-rows').textContent).not.toContain(all.contracts[40]!.symbol)
    expect(element(root, '#market-rows').textContent).not.toContain(all.contracts[121]!.symbol)
    expect(element(root, '#market-rows').textContent).not.toContain(all.contracts[122]!.symbol)
  })

  it('页码和每页数量写入hash，20/50/100控制服务端返回数量', async () => {
    vi.useFakeTimers()
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    expect([...dropdown(root, '#market-page-size').options].map(option => option.value)).toEqual(['20', '50', '100'])
    select(root, 'page-size', '20')
    await flush()
    expect(symbols(root)).toHaveLength(20)
    const page = input(root, '#market-page')
    page.value = '2'
    page.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(Object.fromEntries(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams)).toMatchObject({ page: '2', pageSize: '20' })
    expect(new URLSearchParams(location.hash.split('?')[1]).get('pageSize')).toBe('20')
    expect(element(root, '#market-rows tr td').textContent).toBe('21')
    button(root, '#market-prev').click()
    await flush()
    expect(input(root, '#market-page').value).toBe('1')
    select(root, 'page-size', '100')
    await flush()
    expect(symbols(root)).toHaveLength(100)
    expect(Object.fromEntries(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams)).toMatchObject({ page: '1', pageSize: '100' })
  })

  it('无效页码恢复当前值而不读取，超出末页的页码收敛到末页', async () => {
    vi.useFakeTimers()
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const page = input(root, '#market-page')
    for (const invalid of ['0', '-1', '1.2', '']) {
      page.value = invalid
      page.dispatchEvent(new Event('change', { bubbles: true }))
      await flush()
      expect(page.value).toBe('1')
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
    page.value = '999'
    page.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    expect(page.value).toBe('3')
    expect(symbols(root)).toHaveLength(23)
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('page')).toBe('3')
  })

  it('五种筛选和防抖搜索都发送服务端查询并重置页码，重置后恢复全列表', async () => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/contracts?page=2')
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    for (const [key, value] of [['product', 'coinm'], ['category', 'COIN'], ['label', 'PoW'], ['contractType', 'PERPETUAL'], ['marginAsset', 'BTC']]) {
      select(root, key!, value!)
      await flush()
    }
    expect(Object.fromEntries(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams)).toMatchObject({
      page: '1', product: 'coinm', category: 'COIN', label: 'PoW', contractType: 'PERPETUAL', marginAsset: 'BTC',
    })
    const search = input(root, '#market-search')
    const count = fetcher.mock.calls.length
    search.value = 'ASSET'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(100)
    search.value = 'ASSET00'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(249)
    expect(fetcher).toHaveBeenCalledTimes(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetcher).toHaveBeenCalledTimes(count + 1)
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('search')).toBe('ASSET00')
    const submit = new Event('submit', { bubbles: true, cancelable: true })
    element(root, '#market-filters').dispatchEvent(submit)
    expect(submit.defaultPrevented).toBe(true)
    button(root, '#market-reset').click()
    await flush()
    const query = urlOf(fetcher.mock.calls.at(-1)![0]).searchParams
    expect(query.get('page')).toBe('1')
    for (const key of ['product', 'category', 'label', 'contractType', 'marginAsset', 'search']) expect(query.get(key) ?? '').toBe('')
    expect(symbols(root)).toHaveLength(50)
    expect(search.value).toBe('')
  })

  it('排序按钮请求全量价格及涨跌排序，同列再次点击切换方向', async () => {
    vi.useFakeTimers()
    const all = largeSnapshot()
    const { fetcher } = serve(all)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    button(root, '[data-sort="price"]').click()
    await flush()
    const first = urlOf(fetcher.mock.calls.at(-1)![0]).searchParams
    expect(first.get('sort')).toBe('price')
    expect(symbols(root)[0]).toBe(first.get('order') === 'desc' ? all.contracts[121]?.symbol : all.contracts[0]?.symbol)
    button(root, '[data-sort="price"]').click()
    await flush()
    const second = urlOf(fetcher.mock.calls.at(-1)![0]).searchParams
    expect(second.get('order')).not.toBe(first.get('order'))
    expect(symbols(root)[0]).toBe(second.get('order') === 'desc' ? all.contracts[121]?.symbol : all.contracts[0]?.symbol)
    button(root, '[data-sort="change"]').click()
    await flush()
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('sort')).toBe('change')
    button(root, '[data-sort="change"]').click()
    await flush()
    expect(symbols(root)[0]).toBe(all.contracts[120]?.symbol)
    button(root, '[data-sort="symbol"]').click()
    await flush()
    expect(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams.get('sort')).toBe('symbol')
  })

  it('服务端选项变化仍保留当前筛选值，空结果可重置', async () => {
    vi.useFakeTimers()
    let snapshot = largeSnapshot()
    serve(() => snapshot)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    select(root, 'category', 'COIN')
    await flush()
    snapshot = { ...snapshot, contracts: snapshot.contracts.map(row => ({ ...row, category: 'FX' })) }
    await vi.advanceTimersByTimeAsync(5000)
    expect(dropdown(root, '#market-category').value).toBe('COIN')
    expect(element(root, '#market-rows').textContent).toContain('没有符合筛选条件')
    button(root, '#market-reset').click()
    await flush()
    expect(symbols(root)).toHaveLength(50)
  })

  it.each(['category', 'sort', 'page-size', 'navigation'] as const)('搜索防抖期间操作%s会保留草稿并与新条件一起提交', async (action) => {
    vi.useFakeTimers()
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    if (action === 'category') select(root, 'category', 'COIN')
    else if (action === 'sort') button(root, '[data-sort="price"]').click()
    else if (action === 'page-size') select(root, 'page-size', '20')
    else await followLink(root, 'gainers')
    await flush()
    expect(search.value).toBe('ETH')
    const query = urlOf(fetcher.mock.calls.at(-1)![0]).searchParams
    expect(query.get('search')).toBe('ETH')
    if (action === 'category') expect(query.get('category')).toBe('COIN')
    else if (action === 'sort') expect(query.get('sort')).toBe('price')
    else if (action === 'page-size') expect(query.get('pageSize')).toBe('20')
    else expect(query.get('view')).toBe('gainers')
    await vi.advanceTimersByTimeAsync(250)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('浏览器历史导航以地址中的搜索和页码为准，取消未提交草稿', async () => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/contracts?search=ASSET0')
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    history.replaceState(null, '', '#/contracts?page=2&pageSize=20&search=ASSET')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush()
    expect(search.value).toBe('ASSET')
    expect(Object.fromEntries(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams)).toMatchObject({ page: '2', pageSize: '20', search: 'ASSET' })
    await vi.advanceTimersByTimeAsync(250)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each(['ctrlKey', 'metaKey'] as const)('%s点击保留浏览器原生链接行为，不触发页内读取', async (modifier) => {
    vi.useFakeTimers()
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const link = anchor(root, 'aside a[data-view="gainers"]')
    let preventedByPage: boolean | undefined
    link.addEventListener('click', (event) => {
      preventedByPage = event.defaultPrevented
      // 在观察页面监听器后阻止 jsdom 的外部导航，原生动作由浏览器负责。
      event.preventDefault()
    }, { once: true })
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, [modifier]: true }))
    await flush()
    expect(preventedByPage).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(element(root, 'h1').textContent).toBe('合约列表')
  })

  it('品牌链接回到合约列表，并提交当前搜索草稿', async () => {
    vi.useFakeTimers()
    history.replaceState(null, '', '#/gainers')
    const { fetcher } = serve(largeSnapshot())
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    const search = input(root, '#market-search')
    search.value = 'ETH'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor(root, 'a.brand').dispatchEvent(event)
    await flush()
    expect(event.defaultPrevented).toBe(true)
    expect(element(root, 'h1').textContent).toBe('合约列表')
    expect(anchor(root, 'aside a[data-view="contracts"]').getAttribute('aria-current')).toBe('page')
    expect(Object.fromEntries(urlOf(fetcher.mock.calls.at(-1)![0]).searchParams)).toMatchObject({ view: 'contracts', search: 'ETH' })
    expect(search.value).toBe('ETH')
    await vi.advanceTimersByTimeAsync(250)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('暂停后手动导航被后台打断，恢复可见时补完该页且继续暂停轮询', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    let manualSignal: AbortSignal | undefined
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => respond(singlePage()))
      .mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
        const signal = init?.signal
        if (signal === undefined || signal === null) throw new Error('手动行情请求缺少取消信号。')
        manualSignal = signal
        signal.addEventListener('abort', () => { reject(new Error('测试手动请求已取消')) }, { once: true })
      }))
      .mockImplementation(async () => respond({ ...singlePage(), view: 'gainers' }))
    vi.stubGlobal('fetch', fetcher)
    const root = rootElement()
    dispose = mountMarketPage(root, 5000)
    await flush()
    button(root, '#market-pause').click()
    await followLink(root, 'gainers')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(manualSignal?.aborted).toBe(false)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(manualSignal?.aborted).toBe(true)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(element(root, '#market-rows').textContent).toContain('BTCUSDT')
    expect(element(root, '#market-notice').textContent).toContain('已暂停自动刷新')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
