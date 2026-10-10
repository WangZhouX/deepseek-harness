/** 模拟栏目共享服务账本读取、创建与浏览器生命周期，资金只由服务快照提供。 */
import type { PaperView } from './paper-navigation.ts'
import { paperUrl, paperViews, parsePaperRoute } from './paper-navigation.ts'
import { paperText as text } from './locales/paper.ts'
import { renderSiteHeader } from './site-header.ts'
import { mountPaperAccount } from './paper-account.ts'
import { mountPaperRecords } from './paper-records.ts'
import { mountPaperStatistics } from './paper-statistics.ts'
import { emptyPaperSnapshot, getPaperSession, savePaperDraft } from './paper-session.ts'
import { createPaperAccount, readPaperSnapshot } from './paper-data.ts'
import { MarketPoller } from './poller.ts'
import type { PaperAccountDraft, PaperSnapshot } from './paper-types.ts'
import { paperDate, paperNumber } from './paper-ui.ts'

/**
 * 挂载模拟栏目；串行轮询读取真实账本，创建后重新读取核实，失败保留最后成功快照。
 * @param root - 外层路由持有的页面根节点。
 * @param view - 当前栏目。
 * @param refreshIntervalMs - Host提供的读取间隔。
 * @returns 释放子栏目与本次节点的幂等卸载函数；不接管Hash或访问存储。
 */
export function mountPaperPage(root: HTMLElement, view: PaperView, refreshIntervalMs: number): () => void {
  const document = root.ownerDocument
  const candidate = document.defaultView
  if (candidate === null) throw new Error(text.missingWindow)
  const browserWindow = candidate
  const events = new AbortController()
  const shell = document.createElement('div')
  const page = text.pages[view]
  shell.className = 'app-shell paper-shell'
  shell.innerHTML = `<div class="market-strip" aria-label="${text.accountStatus}"><span class="strip-item">${text.account} <strong data-paper-account-name>${text.loading}</strong></span><span class="strip-item" data-paper-pricing>${text.loading}</span></div>
    ${renderSiteHeader('paper', `<span data-paper-account-name>${text.loading}</span>`)}
    <div class="workspace"><aside class="sidebar"><div class="sidebar-title">${text.directory}</div><div class="sidebar-group">${text.account}</div>
      <nav aria-label="${text.navigation}">${paperViews.map(item => `<a class="sidebar-link" href="${paperUrl(item)}" data-paper-view="${item}"${item === view ? ' aria-current="page"' : ''}>${text.pages[item].title}</a>`).join('')}</nav>
      <div class="sidebar-footer"><strong data-paper-account-name>${text.loading}</strong><span>${text.scope}</span></div></aside>
    <main class="main-content" aria-labelledby="paper-title"><nav class="breadcrumb" aria-label="${text.breadcrumb}"><a href="${paperUrl('overview')}">${text.title}</a><span aria-hidden="true">/</span><span>${page.title}</span></nav>
      <header class="page-heading"><div><h1 id="paper-title">${page.title}</h1><p>${page.description}</p></div><span class="badge" data-paper-account-name>${text.loading}</span></header>
      <div class="notice" data-paper-notice role="status" aria-live="polite"><span data-paper-message></span><button type="button" data-paper-retry>${text.retry}</button></div>
      <p class="paper-note" data-paper-asof></p><p class="paper-note" data-paper-policy></p><p class="paper-note" data-paper-history></p>
      <div data-paper-content></div>
      <p class="paper-note">${text.sessionNote} <a href="#/contracts">${text.marketLink}</a></p>
    </main></div>`
  root.replaceChildren(shell)
  const container = shell.querySelector('[data-paper-content]') as HTMLElement
  let snapshot: PaperSnapshot | undefined
  let error: string | undefined
  let pageHidden = false
  let creation: AbortController | undefined
  function element(selector: string): HTMLElement { return shell.querySelector(selector) as HTMLElement }
  function ownsPage(): boolean { return !events.signal.aborted && parsePaperRoute(browserWindow.location.hash) === view }
  function available(): boolean { return ownsPage() && !document.hidden && !pageHidden }
  function renderStatus(): void {
    root.setAttribute('aria-busy', String(snapshot === undefined && error === undefined))
    const missingName = error === undefined ? text.loading : text.unknownAccount
    const name = snapshot === undefined ? missingName : snapshot.account?.name ?? text.notCreated
    container.hidden = snapshot === undefined
    for (const item of shell.querySelectorAll('[data-paper-account-name]')) item.textContent = name
    const meta = snapshot?.meta
    element('[data-paper-pricing]').textContent = meta == null ? text.loading : text.pricing[meta.pricingStatus]
    const notice = element('[data-paper-notice]')
    const message = error === undefined ? meta?.pricingStatus === 'stale' ? text.stale : ''
      : text.readFailed(error, snapshot !== undefined)
    notice.hidden = message === ''
    element('[data-paper-message]').textContent = message
    element('[data-paper-retry]').hidden = error === undefined
    element('[data-paper-asof]').textContent = meta == null ? '' : text.asOf(paperDate(meta.asOf))
    element('[data-paper-policy]').textContent = meta == null ? '' : text.policy(
      paperNumber(meta.policy.makerFeeRate * 100, 8), paperNumber(meta.policy.takerFeeRate * 100, 8), String(meta.policy.maxLeverage))
    element('[data-paper-history]').textContent = meta == null ? '' : text.history(String(meta.historyLimit), meta.historyTruncated)
  }
  function publish(value: PaperSnapshot): void {
    snapshot = value
    error = undefined
    child.update(value)
    renderStatus()
  }
  async function create(draft: PaperAccountDraft): Promise<void> {
    poller.stop()
    const request = new AbortController()
    creation = request
    ;(element('[data-paper-retry]') as HTMLButtonElement).disabled = true
    try {
      await createPaperAccount(draft, request.signal)
      const value = await readPaperSnapshot(request.signal)
      if (!ownsPage() || request.signal.aborted) return
      if (value.account === null) throw new Error(text.unverifiedAccount)
      publish(value)
    } finally {
      creation = undefined
      ;(element('[data-paper-retry]') as HTMLButtonElement).disabled = false
      if (available()) poller.start()
    }
  }
  let child: { update(value: PaperSnapshot): void; dispose(): void }
  if (view === 'overview' || view === 'settings') {
    child = mountPaperAccount(container, view, emptyPaperSnapshot, getPaperSession().draft, savePaperDraft, create)
  } else if (view === 'statistics') {
    const statistics = mountPaperStatistics(container, emptyPaperSnapshot, Date.now())
    child = { update(value) { statistics.update(value, Date.now()) }, dispose() { statistics.dispose() } }
  } else {
    child = mountPaperRecords(container, view, emptyPaperSnapshot)
  }
  const poller = new MarketPoller(refreshIntervalMs, readPaperSnapshot, (value) => {
    if (!ownsPage()) { poller.stop(); return }
    publish(value)
  }, (failure) => {
    if (!ownsPage()) { poller.stop(); return }
    error = failure.message
    renderStatus()
  })
  function synchronize(): void {
    if (!available()) { poller.stop(); creation?.abort() }
    else if (creation === undefined) poller.start()
  }
  element('[data-paper-retry]').addEventListener('click', () => { if (available() && creation === undefined) { poller.start(); void poller.refresh() } }, { signal: events.signal })
  document.addEventListener('visibilitychange', synchronize, { signal: events.signal })
  browserWindow.addEventListener('pagehide', () => { pageHidden = true; synchronize() }, { signal: events.signal })
  browserWindow.addEventListener('pageshow', () => { pageHidden = false; synchronize() }, { signal: events.signal })
  renderStatus()
  synchronize()
  return () => {
    events.abort()
    poller.stop()
    creation?.abort()
    child.dispose()
    shell.remove()
  }
}
