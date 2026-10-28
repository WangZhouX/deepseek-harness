/** 独立决策账本页面，串行读取最新页与旧页并保留最后成功记录。 */
import { paperDecisionsText as text } from './locales/paper-decisions.ts'
import { readPaperDecisions } from './paper-decision-data.ts'
import type { PaperDecision, PaperDecisionPage, PaperDecisionQuery } from './paper-decision-types.ts'
import { openPaperDialog } from './paper-dialog.ts'
import { parsePaperActorScope, parsePaperRoute, paperUrl } from './paper-navigation.ts'
import { escapePaperHtml as escape, paperActorLabel, paperDate, renderPaperActor } from './paper-ui.ts'
import type { PaperActor } from './paper-types.ts'
import { MarketPoller } from './poller.ts'

function execution(record: PaperDecision): string {
  return record.order === null ? text.status[record.status] : text.orderStatus[record.order.status]
}
function detail(record: PaperDecision, actorId: string | null): string {
  const fields: [string, string][] = [
    [text.fields.id, record.id], [text.fields.requestId, record.requestId], [text.fields.roundId, record.roundId],
    [text.fields.symbol, record.symbol], [text.fields.action, text.action[record.action]], [text.fields.status, text.status[record.status]],
    [text.fields.occurredAt, paperDate(record.occurredAt)], [text.fields.dataAt, paperDate(record.dataAt)],
    [text.fields.summary, record.summary], [text.fields.reasoning, record.reasoning], [text.fields.actor, paperActorLabel(record.actor)],
    [text.fields.actorId, record.actor.id], [text.fields.agentId, record.actor.agentId ?? text.placeholder],
    [text.fields.sessionId, record.actor.sessionId ?? text.placeholder], [text.fields.callId, record.actor.callId ?? text.placeholder],
    [text.fields.rootCallId, record.actor.rootCallId ?? text.placeholder],
  ]
  const order = record.order
  if (order !== null) {
    fields.push([text.fields.orderId, order.id], [text.fields.orderStatus, text.orderStatus[order.status]],
      [text.fields.quantity, `${order.quantity} ${order.quantityAsset}`], [text.fields.filled, `${order.filled} ${order.quantityAsset}`],
      [text.fields.price, order.price === null ? text.orderType.market : `${order.price} ${order.priceAsset}`],
      [text.fields.createdAt, paperDate(order.createdAt)], [text.fields.side, text.side[order.side]],
      [text.fields.type, text.orderType[order.type]], [text.fields.effect, text.effect[order.effect]])
  }
  return `<p>${text.sourceNote}</p><dl class="paper-record-detail paper-decision-detail">${fields.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${label === text.fields.actor ? renderPaperActor(record.actor) : escape(value)}</dd></div>`).join('')}</dl>${order === null ? `<p>${text.unlinked}</p>` : ''}
    <p class="paper-links"><a href="${paperUrl('positions', actorId)}">${text.positions}</a>${order?.status === 'new'
      ? `<a href="${paperUrl('orders', actorId)}">${text.orders}</a>` : order?.status === 'filled' && record.action === 'close'
        ? `<a href="${paperUrl('trades', actorId)}">${text.trades}</a>` : ''}</p>`
}

/**
 * 挂载决策账本；账户快照不参与此模块的读取、空态或错误判定。
 * @param root - 模拟页面持有的内容节点。
 * @param refreshIntervalMs - Host提供的轮询间隔。
 * @param onActor - 成员范围中读到真实负责人后的名称更新回调。
 * @returns 幂等卸载方法，取消请求、计时器、弹窗和浏览器监听。
 */
export function mountPaperDecisions(
  root: HTMLElement, refreshIntervalMs: number, onActor?: (actor: PaperActor) => void,
): { dispose(): void } {
  const document = root.ownerDocument
  const candidate = document.defaultView
  if (candidate === null) throw new Error(text.missingWindow)
  const browser = candidate
  const scope = parsePaperActorScope(browser.location.hash)
  const events = new AbortController()
  const section = document.createElement('section')
  section.className = 'data-panel paper-records paper-decisions'
  section.dataset.decisions = ''
  section.innerHTML = `<div class="table-heading"><h2 id="paper-decisions-title">${text.title}</h2><span class="count" data-decisions-count></span><button type="button" data-decisions-refresh>${text.refresh}</button></div>
    <form class="filters paper-record-filters" data-decisions-filters aria-label="${text.filter}">
      <label class="filter paper-record-search"><span>${text.symbol}</span><input name="symbol" placeholder="${text.symbolHint}" maxlength="40"></label>
      <label class="filter"${scope === null ? '' : ' hidden'}><span>${text.actorId}</span><input name="actorId"${scope === null ? '' : ' type="hidden"'} placeholder="${text.actorHint}" value="${escape(scope ?? '')}"></label>
      <label class="filter"><span>${text.roundId}</span><input name="roundId" placeholder="${text.roundHint}"></label>
      <button type="submit">${text.apply}</button></form>
    <p class="paper-record-feedback" data-decisions-message role="status" aria-live="polite"></p>
    <div class="table-scroll" tabindex="0" aria-labelledby="paper-decisions-title"><table class="paper-table"><colgroup>
      <col class="paper-decision-time"><col class="paper-decision-symbol"><col class="paper-decision-actor"><col class="paper-decision-action">
      <col class="paper-decision-status"><col><col class="paper-decision-details"></colgroup><thead><tr>${text.columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody></tbody></table></div>
    <div class="pagination"><span data-decisions-pagination></span><button type="button" data-decisions-more>${text.more}</button></div>
    <p class="paper-note" data-decisions-window></p><p class="paper-note">${text.sourceNote}</p>`
  root.replaceChildren(section)
  function element(selector: string): HTMLElement { return section.querySelector(selector) as HTMLElement }
  let records: PaperDecision[] = []
  let query: PaperDecisionQuery = { symbol: '', actorId: scope ?? '', roundId: '' }
  let generation = 0
  let loaded = false
  let pageCount = 1
  let loading = false
  let pageHidden = false
  let error: string | undefined
  let nextCursor: string | null = null
  let pending: { generation: number; cursor: string | null } | undefined
  let dialog: ReturnType<typeof openPaperDialog> | undefined
  let detailId: string | undefined
  function ownsPage(): boolean {
    return !events.signal.aborted && parsePaperRoute(browser.location.hash) === 'decisions'
      && parsePaperActorScope(browser.location.hash) === scope
  }
  function available(): boolean { return ownsPage() && !document.hidden && !pageHidden }
  function renderStatus(): void {
    const busy = loading || pending !== undefined
    section.setAttribute('aria-busy', String(busy))
    element('[data-decisions-count]').textContent = text.count(records.length)
    element('[data-decisions-message]').textContent = error === undefined
      ? !loaded && records.length > 0 ? text.refreshingFilter : busy ? text.loading : ''
      : text.readFailed(error, records.length > 0)
    ;(element('[data-decisions-more]') as HTMLButtonElement).disabled = busy || !loaded || nextCursor === null
    element('[data-decisions-pagination]').textContent = loaded && nextCursor === null ? text.noMore : ''
    element('[data-decisions-window]').textContent = text.window(pageCount)
  }
  function renderRows(): void {
    element('tbody').innerHTML = records.length === 0
      ? `<tr><td class="paper-table-empty" colspan="${text.columns.length}"><div class="paper-empty">${loaded
        ? scope !== null ? text.memberEmpty : query.symbol !== '' || query.actorId !== '' || query.roundId !== '' ? text.filteredEmpty : text.empty
        : error === undefined ? text.loading : text.unavailable}</div></td></tr>`
      : records.map(record => `<tr data-decision-id="${escape(record.id)}"><td class="paper-decision-time">${escape(paperDate(record.occurredAt))}</td><td>${escape(record.symbol)}</td>
        <td>${renderPaperActor(record.actor)}</td><td>${text.action[record.action]}</td><td>${execution(record)}</td>
        <td><span class="paper-decision-summary">${escape(record.summary)}</span></td><td><button type="button" data-decision-detail="${escape(record.id)}">${text.details}</button></td></tr>`).join('')
    renderStatus()
    const current = records.find(record => record.id === detailId)
    const body = dialog?.element.querySelector<HTMLElement>('.paper-dialog-body')
    if (current !== undefined && body?.isConnected) {
      const focused = body.contains(document.activeElement) ? document.activeElement?.getAttribute('href') : null
      const scrollTop = body.scrollTop
      body.innerHTML = detail(current, scope)
      body.scrollTop = scrollTop
      if (focused !== null) [...body.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.getAttribute('href') === focused)?.focus()
    } else if (body?.isConnected) body.textContent = text.detailOutsideWindow
  }
  function merge(page: PaperDecisionPage, cursor: string | null): void {
    const ordered = cursor === null ? page.records : [...records, ...page.records]
    const matching = ordered.filter(record => scope === null || record.actor.id === scope)
    records = [...new Map(matching.map(record => [record.id, record])).values()]
    const actor = records.find(record => record.actor.id === scope)?.actor
    if (actor !== undefined) onActor?.(actor)
    nextCursor = page.nextCursor
    if (cursor !== null) pageCount++
    loaded = true
  }
  function continuePending(): void {
    if (pending !== undefined && available()) queueMicrotask(() => { void poller.refresh() })
  }
  const poller = new MarketPoller(refreshIntervalMs, async (signal) => {
    const request = pending ?? { generation, cursor: null }
    const requestQuery = query
    const pages = request.cursor === null ? pageCount : 1
    pending = undefined
    loading = true
    renderStatus()
    let page = await readPaperDecisions(requestQuery, request.cursor, signal)
    const result = [...page.records]
    const visited = new Set<string>()
    for (let index = 1; index < pages && page.nextCursor !== null; index++) {
      signal.throwIfAborted()
      const cursor = page.nextCursor
      if (visited.has(cursor)) throw new Error(text.invalidResponse)
      visited.add(cursor)
      page = await readPaperDecisions(requestQuery, cursor, signal)
      result.push(...page.records)
    }
    return { ...request, page: { records: result, nextCursor: page.nextCursor } }
  }, (result) => {
    if (!ownsPage()) { poller.stop(); return }
    loading = false
    if (result.generation === generation) {
      merge(result.page, result.cursor)
      error = undefined
      renderRows()
    }
    continuePending()
  }, (failure) => {
    if (!ownsPage()) { poller.stop(); return }
    loading = false
    error = failure.message
    renderRows()
    continuePending()
  })
  function request(cursor: string | null): void {
    if (!available()) return
    pending = { generation, cursor }
    renderStatus()
    poller.start()
    void poller.refresh()
  }
  function synchronize(): void {
    if (available()) poller.start()
    else { poller.stop(); loading = false; renderStatus() }
  }
  element('[data-decisions-filters]').addEventListener('submit', (event) => {
    event.preventDefault()
    if (!available()) return
    query = { symbol: (element('[name="symbol"]') as HTMLInputElement).value.trim().toUpperCase(),
      actorId: scope ?? (element('[name="actorId"]') as HTMLInputElement).value.trim(),
      roundId: (element('[name="roundId"]') as HTMLInputElement).value.trim() }
    generation++
    loaded = false
    pageCount = 1
    nextCursor = null
    error = undefined
    dialog?.close()
    detailId = undefined
    poller.stop()
    request(null)
  }, { signal: events.signal })
  element('[data-decisions-refresh]').addEventListener('click', () => { request(null) }, { signal: events.signal })
  element('[data-decisions-more]').addEventListener('click', () => { if (loaded && nextCursor !== null && !loading && pending === undefined) request(nextCursor) }, { signal: events.signal })
  section.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof browser.Element)) return
    const button = target.closest<HTMLButtonElement>('[data-decision-detail]')
    const record = records.find(item => item.id === button?.dataset.decisionDetail)
    if (record === undefined) return
    dialog?.close()
    detailId = record.id
    dialog = openPaperDialog(section, text.detailTitle, detail(record, scope))
  }, { signal: events.signal })
  document.addEventListener('visibilitychange', synchronize, { signal: events.signal })
  browser.addEventListener('pagehide', () => { pageHidden = true; synchronize() }, { signal: events.signal })
  browser.addEventListener('pageshow', () => { pageHidden = false; synchronize() }, { signal: events.signal })
  renderRows()
  synchronize()
  return { dispose() { events.abort(); poller.stop(); dialog?.close(); section.remove() } }
}
