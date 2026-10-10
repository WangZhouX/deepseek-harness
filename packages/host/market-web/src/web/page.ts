/** 独立行情页面的 DOM 所有者；导航和分页消费同源接口，不加载 DSH 会话。 */
import type { MarketContract, MarketSource } from '@deepseek-ai/dsh-host-market-binance'
import type { MarketPage, MarketPageQuery, MarketPageView } from '../protocol.ts'
import { decodeMarketPage } from './decode.ts'
import { text } from './locale.ts'
import { initialQuery, parseLocation, queryUrl, routeUrl } from './navigation.ts'
import { MarketPoller } from './poller.ts'
import { formatAmount } from './view.ts'
import { detailUrl, parseDetailRoute } from './detail-navigation.ts'
import { renderSiteHeader } from './site-header.ts'
import { parsePaperRoute } from './paper-navigation.ts'

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function translated(raw: string, labels: Readonly<Record<string, string>>): string {
  const label = Object.hasOwn(labels, raw) ? labels[raw] : undefined
  return label === undefined ? raw : `${label} · ${raw}`
}

function price(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 })
}

function change(row: MarketContract): string {
  const value = row.ticker?.priceChangePercent
  return value === undefined || value === null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
}

function changeClass(row: MarketContract): string {
  const value = row.ticker?.priceChangePercent
  return value === undefined || value === null || value === 0 ? 'muted' : value > 0 ? 'positive' : 'negative'
}

function time(value: number | null): string {
  return value === null ? text.never : new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function renderSource(source: MarketSource): string {
  return `<div class="source"><div class="source-line"><span class="source-name">${escapeHtml(source.name)}</span>
    <span class="badge status-${source.status}">${text.sourceStatus[source.status]}</span></div>
    <div class="source-time">${text.lastSuccess}：${escapeHtml(time(source.lastSuccessfulAt))}</div>
    ${source.error === null ? '' : `<div class="source-error">${escapeHtml(source.error)}</div>`}</div>`
}

function renderRow(row: MarketContract, number: number, returnTo: string): string {
  const ticker = row.ticker
  const primaryAmount = ticker === null ? null : ticker.quoteVolume ?? ticker.volume
  const secondaryAmount = ticker === null ? null : ticker.baseVolume ?? (ticker.quoteVolume === null ? null : ticker.volume)
  const href = detailUrl({ product: row.product, symbol: row.symbol, interval: '15m', returnTo })
  return `<tr><td class="row-number">${String(number)}</td><td><a class="symbol contract-link" href="${escapeHtml(href)}">${escapeHtml(row.symbol)}</a><span class="secondary">${text.products[row.product]} · ${escapeHtml(translated(row.contractType, text.types))}</span></td>
    <td>${price(ticker?.lastPrice)}<span class="quote-unit">${escapeHtml(row.quoteAsset)}</span></td>
    <td class="change-value ${changeClass(row)}">${change(row)}</td>
    <td>${price(ticker?.highPrice)}</td><td>${price(ticker?.lowPrice)}</td>
    <td>${escapeHtml(formatAmount(primaryAmount))}${secondaryAmount === null ? '' : `<span class="secondary">${escapeHtml(formatAmount(secondaryAmount))}</span>`}</td>
    <td>${escapeHtml(row.marginAsset)}</td>
    <td class="tags-cell">${escapeHtml(row.category === null ? text.unknownCategory : translated(row.category, text.categories))}<div>${row.labels.map(label => `<span class="tag">${escapeHtml(label)}</span>`).join('')}</div></td></tr>`
}

function selectMarkup(key: string, label: string, all: string): string {
  return `<div class="filter"><label for="market-${key}">${label}</label><select id="market-${key}"><option value="">${all}</option></select></div>`
}

const views: readonly MarketPageView[] = ['contracts', 'gainers', 'losers']
const descriptions = { contracts: text.listDescription, gainers: text.gainersDescription, losers: text.losersDescription }

/**
 * 挂载导航、筛选和分页行情；调用返回函数停止请求及事件监听。
 * @param root - 由页面持有的根节点。
 * @param refreshIntervalMs - 连续两次当前页读取之间的毫秒间隔。
 * @returns 页面卸载函数。
 */
export function mountMarketPage(root: HTMLElement, refreshIntervalMs: number): () => void {
  const document = root.ownerDocument
  const browserWindow = document.defaultView
  if (browserWindow === null) throw new Error('行情页面缺少浏览器窗口。')
  const window = browserWindow
  root.innerHTML = `<div class="app-shell"><div class="market-strip" aria-label="${text.publicData}">
    <span class="strip-item">${text.total} <strong id="market-total">—</strong></span>
    <span class="strip-item">${text.up} <strong id="market-up" class="positive">—</strong></span>
    <span class="strip-item">${text.down} <strong id="market-down" class="negative">—</strong></span>
    <span class="strip-item source-status" id="market-status">${text.publicData} · ${text.exchange}</span></div>
    ${renderSiteHeader('market', `<span>${text.exchange} · ${text.basicData}</span><button id="market-pause" type="button">${text.pause}</button>`)}
    <div class="workspace"><aside class="sidebar"><div class="sidebar-title">${text.marketDirectory}</div><div class="sidebar-group">${text.contractData}</div>
    <nav aria-label="${text.contractNavigation}">${views.map(view => `<a class="sidebar-link" href="#/${view}" data-view="${view}">${text[view]}</a>`).join('')}</nav>
    <div class="sidebar-footer"><strong>${text.exchange} · ${text.publicData}</strong><span>${text.marketScope}</span></div></aside>
    <main class="main-content"><div class="breadcrumb">${text.dataNav}<span>/</span>${text.contractData}<span>/</span><span id="market-breadcrumb"></span></div>
    <header class="page-heading"><div><h1 id="market-title"></h1><p id="market-description"></p></div><span class="badge">${text.exchange}</span></header>
    <form class="filters" id="market-filters" role="search" aria-label="${text.search}">
    ${selectMarkup('product', text.product, text.allProducts)}${selectMarkup('category', text.category, text.allCategories)}
    ${selectMarkup('label', text.label, text.allLabels)}${selectMarkup('contractType', text.contractType, text.allTypes)}${selectMarkup('marginAsset', text.marginAsset, text.allMargins)}
    <div class="filter filter-search"><label for="market-search">${text.search}</label><input id="market-search" type="search" autocomplete="off" placeholder="${text.searchPlaceholder}"></div>
    <button type="button" id="market-reset">${text.reset}</button></form>
    <div class="notice" id="market-notice" role="status" hidden></div>
    <section class="data-panel"><div class="table-heading"><h2 id="market-table-title"></h2><span class="count" id="market-count">${text.loading}</span><span id="market-updated">${text.lastSuccess}：${text.never}</span></div>
    <div class="table-scroll"><table><thead><tr><th scope="col">${text.number}</th>
    ${(['symbol', 'price', 'change'] as const).map(key => `<th scope="col" id="market-sort-${key}" aria-sort="none"><button type="button" class="sort-button" data-sort="${key}">${text[key]} <span class="sort-direction" aria-hidden="true">↕</span></button></th>`).join('')}
    ${[text.high, text.low, text.amount, text.marginAsset, text.tags].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody id="market-rows"></tbody></table></div>
    <nav class="pagination" aria-label="${text.pagination}"><span id="market-page-summary" class="page-summary"></span><div class="page-controls">
    <label for="market-page-size">${text.perPagePrefix}</label><select id="market-page-size" aria-label="${text.perPage}"><option>20</option><option selected>50</option><option>100</option></select>
    <button type="button" id="market-prev">${text.previous}</button><label for="market-page">${text.pagePrefix}</label><input id="market-page" type="number" min="1" step="1" value="1" aria-label="${text.page}"><span id="market-page-total"></span><button type="button" id="market-next">${text.next}</button></div></nav></section>
    <p class="note">${text.units}</p><footer class="footer"><span>${text.rolling}</span><details><summary>${text.sourceDetails}</summary><div class="source-list" id="market-sources"><div class="source">${text.noSources}</div></div></details></footer>
    </main></div></div>`

  function element(selector: string): HTMLElement {
    // 选择器均由本函数上方生成的固定页面结构提供。
    return root.querySelector<HTMLElement>(selector) as HTMLElement
  }
  function field(selector: string): HTMLInputElement | HTMLSelectElement {
    return root.querySelector<HTMLInputElement | HTMLSelectElement>(selector) as HTMLInputElement | HTMLSelectElement
  }

  let query = parseLocation(window.location.hash)
  let snapshot: MarketPage | undefined
  let loadedQuery = ''
  let failed = false
  let paused = false
  let manualReadPending = true
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  const events = new AbortController()
  const fields = ['product', 'category', 'label', 'contractType', 'marginAsset'] as const
  const search = field('#market-search')
  const pause = element('#market-pause')
  const prev = element('#market-prev') as HTMLButtonElement
  const next = element('#market-next') as HTMLButtonElement
  const pageInput = field('#market-page') as HTMLInputElement

  function isListLocation(): boolean {
    return parseDetailRoute(window.location.hash) === null && parsePaperRoute(window.location.hash) === null
  }

  function ownsLocation(): boolean {
    // 原生地址变化先于 hashchange；查询解析保留等价参数及服务端页码校正。
    return isListLocation() && queryUrl(parseLocation(window.location.hash)) === queryUrl(query)
  }

  function updateOptions(
    key: typeof fields[number], values: readonly string[], all: string, labels: Readonly<Record<string, string>> = {},
  ): void {
    const select = field(`#market-${key}`)
    const selected = query[key]
    const choices = [...new Set([...values, ...(selected === '' ? [] : [selected])])].sort()
    const markup = `<option value="">${all}</option>${choices.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(translated(value, labels))}</option>`).join('')}`
    if (select.innerHTML !== markup) select.innerHTML = markup
    select.value = selected
  }

  function render(): void {
    const current = loadedQuery === queryUrl(query) ? snapshot : undefined
    root.setAttribute('aria-busy', String(current === undefined && !failed))
    pause.textContent = paused ? text.resume : text.pause
    element('#market-title').textContent = text[query.view]
    element('#market-table-title').textContent = text[query.view]
    element('#market-breadcrumb').textContent = text[query.view]
    element('#market-description').textContent = descriptions[query.view]
    for (const link of root.querySelectorAll<HTMLAnchorElement>('a[data-view]')) {
      const active = link.dataset.view === query.view || (link.closest('.top-nav') !== null && link.dataset.view === 'gainers' && query.view === 'losers')
      if (active) link.setAttribute('aria-current', 'page')
      else link.removeAttribute('aria-current')
      const view = link.dataset.view as MarketPageView
      link.href = routeUrl({ ...query, view, page: 1 })
    }
    for (const key of ['symbol', 'price', 'change'] as const) {
      const sort = query.view === 'contracts' ? query.sort : 'change'
      const order = query.view === 'losers' ? 'asc' : query.view === 'gainers' ? 'desc' : query.order
      const heading = element(`#market-sort-${key}`)
      heading.setAttribute('aria-sort', sort === key ? order === 'asc' ? 'ascending' : 'descending' : 'none')
      const button = heading.querySelector('button') as HTMLButtonElement
      button.disabled = query.view !== 'contracts'
      const direction = heading.querySelector('.sort-direction') as HTMLElement
      direction.textContent = sort === key ? order === 'asc' ? '↑' : '↓' : '↕'
    }
    const notice = element('#market-notice')
    let message = ''
    if (failed) message = `${text.transportError}。${current === undefined ? text.firstError : text.retained}`
    else if (snapshot?.sources.some(source => source.status === 'error' || source.status === 'stale')) message = text.stale
    if (paused) message = `${text.paused}${message === '' ? '' : `。${message}`}`
    notice.hidden = message === ''
    notice.replaceChildren(document.createTextNode(message))
    if (failed) {
      const retry = document.createElement('button')
      retry.id = 'market-retry'
      retry.type = 'button'
      retry.textContent = text.retry
      retry.addEventListener('click', () => { manualReadPending = true; poller.start(); void poller.refresh() }, { signal: events.signal })
      notice.append(retry)
    }
    updateOptions('product', snapshot?.options.products ?? [], text.allProducts, text.products)
    updateOptions('category', snapshot?.options.categories ?? [], text.allCategories, text.categories)
    updateOptions('label', snapshot?.options.labels ?? [], text.allLabels)
    updateOptions('contractType', snapshot?.options.contractTypes ?? [], text.allTypes, text.types)
    updateOptions('marginAsset', snapshot?.options.marginAssets ?? [], text.allMargins)
    field('#market-page-size').value = String(query.pageSize)
    pageInput.value = String(query.page)
    pageInput.max = String(current?.totalPages ?? query.page)
    prev.disabled = current === undefined || current.page <= 1
    next.disabled = current === undefined || current.page >= current.totalPages
    element('#market-page-total').textContent = `${text.pageSuffix} / ${text.pageTotal} ${String(current?.totalPages ?? '—')} ${text.pageSuffix}`
    element('#market-page-summary').textContent = `${text.pageTotal} ${String(current?.total ?? '—')} ${text.pageRecords}`
    element('#market-count').textContent = current === undefined ? text.loading : `${text.displayed} ${String(current.contracts.length)} / ${String(current.total)} ${text.countUnit}`
    if (snapshot !== undefined) {
      element('#market-sources').innerHTML = snapshot.sources.length === 0 ? `<div class="source">${text.noSources}</div>` : snapshot.sources.map(renderSource).join('')
      element('#market-total').textContent = String(snapshot.summary.total)
      element('#market-up').textContent = String(snapshot.summary.up)
      element('#market-down').textContent = String(snapshot.summary.down)
      element('#market-status').textContent = `${text.exchange} · ${snapshot.sources.map(source => `${text.products[source.product]} ${text.sourceStatus[source.status]}`).join(' / ')}`
    }
    element('#market-updated').textContent = `${text.lastSuccess}：${time(current?.updatedAt ?? null)}`
    let emptyMessage: string = failed ? text.firstError : text.loading
    if (current !== undefined) {
      if (current.summary.total > 0) emptyMessage = query.view === 'gainers' ? text.noGainers : query.view === 'losers' ? text.noLosers : text.noMatches
      else if (current.sources.some(source => source.status === 'error')) emptyMessage = text.firstError
      else if (current.sources.some(source => source.status === 'loading')) emptyMessage = text.loading
      else emptyMessage = text.empty
    }
    element('#market-rows').innerHTML = current === undefined || current.contracts.length === 0 ? `<tr><td colspan="9" class="empty">${emptyMessage}</td></tr>`
      : current.contracts.map((row, index) => renderRow(row, (current.page - 1) * current.pageSize + index + 1, routeUrl(query))).join('')
  }

  const poller = new MarketPoller(refreshIntervalMs, async (signal) => {
    const response = await fetch(queryUrl(query), { signal, cache: 'no-store' })
    if (!response.ok) throw new Error(`${text.requestFailed}（HTTP ${String(response.status)}）。`)
    return decodeMarketPage(await response.json())
  }, (value) => {
    if (!ownsLocation()) { clearTimeout(searchTimer); poller.stop(); return }
    snapshot = value
    query = { ...query, page: value.page }
    loadedQuery = queryUrl(query)
    window.history.replaceState(null, '', routeUrl(query))
    failed = false
    manualReadPending = false
    if (paused) poller.stop()
    render()
  }, () => {
    if (!ownsLocation()) { clearTimeout(searchTimer); poller.stop(); return }
    failed = true
    manualReadPending = false
    if (paused) poller.stop()
    render()
  })

  function withSearchDraft(value: MarketPageQuery): MarketPageQuery {
    const draft = search.value.trim()
    return { ...value, search: draft, page: draft === query.search ? value.page : 1 }
  }

  function navigate(value: MarketPageQuery, history: 'push' | 'replace' = 'push'): void {
    clearTimeout(searchTimer)
    if (!isListLocation() || (history === 'push' && !ownsLocation())) { poller.stop(); return }
    search.value = value.search
    if (queryUrl(value) === queryUrl(query)) return
    query = value
    failed = false
    manualReadPending = true
    poller.stop()
    element('.table-scroll').scrollTop = 0
    if (history === 'push') window.history.pushState(null, '', routeUrl(query))
    else window.history.replaceState(null, '', routeUrl(query))
    render()
    if (!document.hidden) poller.start()
  }
  for (const key of fields) field(`#market-${key}`).addEventListener('change', () => {
    const selected = field(`#market-${key}`).value
    // product 的值由当前受控选项生成，其他字段原样保留币安分类。
    navigate(parseLocation(routeUrl(withSearchDraft({ ...query, [key]: selected, page: 1 }))))
  }, { signal: events.signal })
  search.addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { navigate({ ...query, search: search.value.trim(), page: 1 }) }, 250)
  }, { signal: events.signal })
  element('#market-filters').addEventListener('submit', (event) => {
    event.preventDefault()
    navigate({ ...query, search: search.value.trim(), page: 1 })
  }, { signal: events.signal })
  element('#market-reset').addEventListener('click', () => { navigate({ ...initialQuery, view: query.view, pageSize: query.pageSize }) }, { signal: events.signal })
  prev.addEventListener('click', () => { navigate(withSearchDraft({ ...query, page: query.page - 1 })) }, { signal: events.signal })
  next.addEventListener('click', () => { navigate(withSearchDraft({ ...query, page: query.page + 1 })) }, { signal: events.signal })
  pageInput.addEventListener('change', () => {
    const page = pageInput.valueAsNumber
    if (Number.isSafeInteger(page) && page >= 1) navigate(withSearchDraft({ ...query, page: Math.min(page, Number(pageInput.max)) }))
    else pageInput.value = String(query.page)
  }, { signal: events.signal })
  field('#market-page-size').addEventListener('change', () => {
    // 每页条数由固定的三个选项提供。
    const pageSize = Number(field('#market-page-size').value) as MarketPageQuery['pageSize']
    navigate(withSearchDraft({ ...query, page: 1, pageSize }))
  }, { signal: events.signal })
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-sort]')) button.addEventListener('click', () => {
    const sort = button.dataset.sort as MarketPageQuery['sort']
    navigate(withSearchDraft({ ...query, sort, order: query.sort === sort && query.order === 'asc' ? 'desc' : 'asc', page: 1 }))
  }, { signal: events.signal })
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[data-view], a.brand')) link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const view = (link.dataset.view ?? 'contracts') as MarketPageView
    navigate(withSearchDraft({ ...query, view, page: 1 }))
  }, { signal: events.signal })
  pause.addEventListener('click', () => {
    paused = !paused
    if (paused) { manualReadPending = false; poller.stop() }
    else if (!document.hidden) poller.start()
    render()
  }, { signal: events.signal })
  window.addEventListener('hashchange', () => {
    if (isListLocation()) navigate(parseLocation(window.location.hash), 'replace')
  }, { signal: events.signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) poller.stop()
    else if (!paused || manualReadPending) poller.start()
  }, { signal: events.signal })
  window.addEventListener('pagehide', () => { clearTimeout(searchTimer); poller.stop() }, { signal: events.signal })
  window.addEventListener('pageshow', () => { if ((!paused || manualReadPending) && !document.hidden) poller.start() }, { signal: events.signal })
  search.value = query.search
  render()
  if (!document.hidden) poller.start()
  return () => { clearTimeout(searchTimer); events.abort(); poller.stop() }
}
