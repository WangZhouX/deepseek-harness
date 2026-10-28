/** 列表、详情和模拟交易各自拥有生命周期；切换时释放旧页并隔离延迟加载。 */
import { parseDetailRoute, detailUrl } from './detail-navigation.ts'
import { parsePaperActorScope, parsePaperRoute, paperUrl } from './paper-navigation.ts'
import { text } from './locale.ts'
import { mountMarketPage } from './page.ts'
import type { IndicatorRuntimeConfig } from '../indicators/types.ts'

/**
 * 挂载交易工作台路由；列表查询由列表页处理，详情与模拟栏目切换会卸载旧页。
 * @param root - 页面根节点。
 * @param refreshIntervalMs - 页面读取间隔。
 * @param config - Host显式提供并已校验的指标资源配置。
 * @returns 取消路由监听并卸载当前页的函数。
 */
export function mountMarketApplication(root: HTMLElement, refreshIntervalMs: number, config: IndicatorRuntimeConfig): () => void {
  const candidate = root.ownerDocument.defaultView
  if (candidate === null) throw new Error('行情页面缺少浏览器窗口。')
  const browserWindow = candidate
  const events = new AbortController()
  let current = ''
  let generation = 0
  let unmount: (() => void) | undefined
  function route(): void {
    const detail = parseDetailRoute(browserWindow.location.hash)
    const paper = parsePaperRoute(browserWindow.location.hash)
    const key = paper !== null ? paperUrl(paper, parsePaperActorScope(browserWindow.location.hash)) : detail === null ? 'list' : detailUrl(detail)
    if (key === current) return
    current = key
    const revision = ++generation
    unmount?.()
    unmount = undefined
    let load: Promise<() => () => void>
    let returnTo: string
    if (paper !== null) {
      load = import('./paper-page.ts').then(({ mountPaperPage }) => () => mountPaperPage(root, paper, refreshIntervalMs))
      returnTo = '#/contracts'
    } else if (detail !== null) {
      load = import('./detail.ts').then(({ mountContractDetail }) => () => mountContractDetail(root, detail, refreshIntervalMs, config))
      returnTo = detail.returnTo
    } else {
      unmount = mountMarketPage(root, refreshIntervalMs)
      return
    }
    root.setAttribute('aria-busy', 'true')
    root.textContent = paper === null ? text.loading : text.paperLoading
    void load.then((mount) => {
      if (revision !== generation) return
      unmount = mount()
    }).catch(() => {
      if (revision !== generation) return
      root.setAttribute('aria-busy', 'false')
      root.textContent = paper === null ? text.firstError : text.paperError
      const back = root.ownerDocument.createElement('a')
      back.href = returnTo
      back.textContent = text.contracts
      root.append(back)
    })
  }
  browserWindow.addEventListener('hashchange', route, { signal: events.signal })
  route()
  return () => { ++generation; events.abort(); unmount?.() }
}
