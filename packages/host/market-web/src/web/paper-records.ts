/** 模拟交易记录的浏览器展示、筛选与详情。 */
import type { PaperSnapshot, PaperTableView } from './paper-types.ts'
import type { PaperActor } from './paper-types.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { detailUrl } from './detail-navigation.ts'
import { paperUrl } from './paper-navigation.ts'
import { paperRecordsText as text } from './locales/paper-records.ts'
import { escapePaperHtml as escape, paperDate, paperMoney, paperNumber, downloadPaperCsv, paperActorLabel, renderPaperActor } from './paper-ui.ts'
import { openPaperDialog } from './paper-dialog.ts'

type FieldKey = keyof typeof text.fields
interface RecordField {
  readonly value: string
  readonly tone?: string
  readonly progress?: number
  readonly html?: string
}
interface RecordRow {
  readonly id: string
  readonly time: number
  readonly fields: Partial<Record<FieldKey, RecordField>>
  readonly categories: Readonly<Record<string, string>>
  readonly actor?: PaperActor
  readonly actors?: readonly PaperActor[]
  readonly contract?: { readonly product: 'usdm' | 'coinm'; readonly symbol: string }
}
interface RecordFilter { readonly name: keyof typeof text.filter; readonly options: readonly (readonly [string, string])[] }

const columns: Record<PaperTableView, readonly FieldKey[]> = {
  positions: ['symbol', 'side', 'quantity', 'entryPrice', 'markPrice', 'unrealizedPnl', 'margin', 'leverage', 'actor'],
  orders: ['symbol', 'side', 'type', 'price', 'quantity', 'filled', 'status', 'createdAt', 'actor'],
  trades: ['closedAt', 'symbol', 'side', 'entryPrice', 'exitPrice', 'quantity', 'netPnl', 'totalFee', 'openingActor'],
  ledger: ['occurredAt', 'type', 'asset', 'change', 'balance', 'reference'],
  risk: ['occurredAt', 'severity', 'symbol', 'condition', 'result', 'actor'],
}

function field(value: string): RecordField { return { value } }
function money(value: number, asset: string, signed = false): RecordField {
  return { value: paperMoney(value, asset), tone: signed ? (value > 0 ? 'positive' : value < 0 ? 'negative' : 'neutral') : 'neutral' }
}
function price(value: number | null, asset: string): RecordField {
  return field(value === null ? text.placeholder : paperMoney(value, asset))
}
function actorField(actor: PaperActor): RecordField { return { value: paperActorLabel(actor), html: renderPaperActor(actor) } }
function actorKey(actor: PaperActor): string { return `actor:${actor.id}` }
function rowActors(row: RecordRow): readonly PaperActor[] { return row.actors ?? [row.actor as PaperActor] }

function records(view: PaperTableView, snapshot: PaperSnapshot): RecordRow[] {
  switch (view) {
    case 'positions': return snapshot.positions.map(row => ({ id: row.id, time: row.openedAt, actor: row.actor, contract: row,
      categories: { product: row.product, side: row.side }, fields: {
        id: field(row.id), product: field(text.product[row.product]), symbol: field(row.symbol), side: field(text.side[row.side]),
        quantity: money(row.quantity, row.quantityAsset), entryPrice: money(row.entryPrice, row.priceAsset),
        markPrice: money(row.markPrice, row.priceAsset),
        unrealizedPnl: money(row.unrealizedPnl, row.pnlAsset, true), margin: money(row.margin, row.marginAsset),
        leverage: field(`${paperNumber(row.leverage)} ${text.leverageSuffix}`), openedAt: field(paperDate(row.openedAt)), actor: actorField(row.actor),
        takeProfit: price(row.takeProfit, row.priceAsset), stopLoss: price(row.stopLoss, row.priceAsset),
      } }))
    case 'orders': return snapshot.orders.map(row => ({ id: row.id, time: row.createdAt, actor: row.actor, contract: row,
      categories: { product: row.product, side: row.side, type: row.type, status: row.status }, fields: {
        id: field(row.id), product: field(text.product[row.product]), symbol: field(row.symbol), side: field(text.side[row.side]),
        type: field(text.orderType[row.type]), price: price(row.price, row.priceAsset), quantity: money(row.quantity, row.quantityAsset),
        filled: { value: `${paperNumber(row.filled, 8)} / ${paperMoney(row.quantity, row.quantityAsset)}`,
          progress: row.quantity === 0 ? 0 : Math.min(100, Math.max(0, row.filled / row.quantity * 100)) },
        status: field(text.orderStatus[row.status]), createdAt: field(paperDate(row.createdAt)), actor: actorField(row.actor),
      } }))
    case 'trades': return snapshot.closedTrades.map(row => ({ id: row.id, time: row.closedAt, actor: row.actor, actors: row.actors, contract: row,
      categories: { product: row.product, side: row.side }, fields: {
        id: field(row.id), orderId: field(row.orderId), product: field(text.product[row.product]),
        symbol: field(row.symbol), side: field(text.side[row.side]),
        entryPrice: money(row.entryPrice, row.priceAsset), exitPrice: money(row.exitPrice, row.priceAsset),
        quantity: money(row.quantity, row.quantityAsset),
        amount: money(row.amount, row.amountAsset),
        totalFee: money(row.fee, row.feeAsset), realizedPnl: money(row.realizedPnl, row.pnlAsset, true),
        netPnl: money(row.netPnl, row.pnlAsset, true),
        openedAt: field(paperDate(row.openedAt)), closedAt: field(paperDate(row.closedAt)), openingActor: actorField(row.actor),
        closeActor: actorField(row.closeActor), actors: { value: row.actors.map(paperActorLabel).join(text.actorSeparator),
          html: row.actors.map(renderPaperActor).join(text.actorSeparator) },
      } }))
    case 'ledger': return snapshot.ledger.map(row => ({ id: row.id, time: row.occurredAt,
      categories: { type: row.type, asset: row.asset }, fields: {
        id: field(row.id), type: field(text.ledgerType[row.type]), asset: field(row.asset),
        change: money(row.amount, row.asset, true), balance: money(row.balance, row.asset),
        occurredAt: field(paperDate(row.occurredAt)), reference: field(row.reference) } }))
    case 'risk': return snapshot.risk.map(row => ({ id: row.id, time: row.occurredAt, actor: row.actor,
      categories: { severity: row.severity }, fields: { id: field(row.id), severity: { value: text.severity[row.severity], tone: `risk-${row.severity}` },
        symbol: field(row.symbol ?? text.placeholder), condition: field(row.condition), result: field(row.result),
        occurredAt: field(paperDate(row.occurredAt)), actor: actorField(row.actor) } }))
    /* v8 ignore next -- 五种封闭栏目已全部处理；保留TypeScript穷尽检查，调用方不能传入其他栏目。 */
    default: return assertNever(view)
  }
}

function dictionaryOptions(dictionary: Readonly<Record<string, string>>): (readonly [string, string])[] {
  return Object.entries(dictionary)
}

function filters(view: PaperTableView, rows: readonly RecordRow[]): RecordFilter[] {
  const result: RecordFilter[] = []
  if (view === 'positions' || view === 'orders' || view === 'trades') {
    result.push({ name: 'product', options: dictionaryOptions(text.product) }, { name: 'side', options: dictionaryOptions(text.side) })
  }
  if (view === 'orders') result.push({ name: 'type', options: dictionaryOptions(text.orderType) },
    { name: 'status', options: dictionaryOptions(text.orderStatus) })
  if (view === 'ledger') result.push({ name: 'type', options: dictionaryOptions(text.ledgerType) },
    { name: 'asset', options: [...new Set(rows.map(row => row.categories.asset as string))].sort().map(asset => [asset, asset]) })
  if (view === 'risk') result.push({ name: 'severity', options: dictionaryOptions(text.severity) })
  if (view !== 'ledger') {
    const names = new Map(rows.flatMap(row => rowActors(row).map(actor => [actorKey(actor), actorField(actor).value] as const)))
    result.push({ name: 'source', options: [...dictionaryOptions(text.actor), ...names.entries()] })
  }
  return result
}

function selectHtml(name: string, label: string, options: readonly (readonly [string, string])[]): string {
  return `<label class="filter"><span>${escape(label)}</span><select name="${name}">${options.map(([value, title]) =>
    `<option value="${escape(value)}">${escape(title)}</option>`).join('')}</select></label>`
}

function fieldHtml(item: RecordField): string {
  const value = item.html ?? escape(item.value)
  const content = item.tone === undefined ? value : `<span class="paper-${item.tone}">${value}</span>`
  return item.progress === undefined ? content : `<div class="paper-order-progress">${content}<progress max="100" value="${String(item.progress)}" aria-label="${text.progress}"></progress></div>`
}

function emptyHtml(view: PaperTableView, account: boolean, matched: boolean, actorId: string | null): string {
  if (actorId !== null && !matched) return `<div class="paper-empty"><h3>${text.memberEmpty[view]}</h3><p>${text.memberEmptyDescription}</p></div>`
  const title = matched ? text.noMatches : account ? text.empty[view] : text.noAccount
  const description = matched ? text.noMatchesDescription : account ? view === 'trades' ? text.closedEmptyDescription : text.emptyDescription : text.noAccountDescription
  return `<div class="paper-empty"><h3>${title}</h3><p>${description}</p>${matched ? '' :
    `<div class="paper-links">${account && view === 'trades' ? `<a href="${paperUrl('positions')}">${text.positions}</a>` : `<a href="${paperUrl('overview')}">${text.overview}</a><a href="${paperUrl('settings')}">${text.settings}</a>`}</div>`}</div>`
}

/**
 * 在容器中挂载只读记录表格。
 * @param container - 记录区域容器。
 * @param view - 五类记录栏目。
 * @param snapshot - 仅供展示的账户快照。
 * @param actorId - 可选成员范围；持仓与委托匹配负责人，平仓记录匹配全部参与者。
 * @returns 保留筛选与焦点的快照更新方法及释放方法。
 */
export function mountPaperRecords(container: HTMLElement, view: PaperTableView, snapshot: PaperSnapshot, actorId?: string | null): {
  update(this: void, snapshot: PaperSnapshot): void
  dispose(this: void): void
} {
  const scope = view === 'positions' || view === 'orders' || view === 'trades' ? actorId ?? null : null
  const scopedRecords = () => records(view, snapshot).filter(row => scope === null || rowActors(row).some(actor => actor.id === scope))
  let rows = scopedRecords()
  let choices = filters(view, rows)
  const section = container.ownerDocument.createElement('section')
  section.className = 'data-panel paper-records'
  const headingId = `paper-records-${view}-heading`
  section.setAttribute('aria-labelledby', headingId)
  section.innerHTML = `<div class="table-heading"><h2 id="${headingId}">${text.titles[view]}</h2><span class="count paper-record-count" aria-live="polite"></span></div>
    <form class="filters paper-record-filters" aria-label="${text.titles[view]}">
      <label class="filter paper-record-search"><span>${text.search}</span><input name="search" type="search" placeholder="${text.searchPlaceholder}" autocomplete="off"></label>
      ${choices.map(choice => selectHtml(choice.name, text.filter[choice.name], [['', text.all], ...choice.options])).join('')}
      ${selectHtml('sort', text.sort, [['latest', text.latest], ['oldest', text.oldest]])}
      <button type="button" data-paper-action="reset">${text.reset}</button>
      <button type="button" data-paper-action="export">${text.export}</button>
    </form><p class="paper-export-note">${text.exportNote}</p><p class="paper-record-feedback" role="status"></p>
    <div class="table-scroll" tabindex="0" role="region" aria-labelledby="${headingId}"><table class="paper-table" aria-labelledby="${headingId}">
      <thead><tr>${text.columns[view].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody></tbody></table></div>
    <div class="pagination"><span class="paper-page-status" aria-live="polite"></span><div class="page-controls">
      ${selectHtml('pageSize', text.pageSize, [['10', '10'], ['20', '20'], ['50', '50']])}
      <button type="button" data-paper-action="previous">${text.previous}</button><button type="button" data-paper-action="next">${text.next}</button>
    </div></div><p class="paper-note">${text.sourceNote}</p>${scope === null ? '' : `<p class="paper-note">${view === 'trades' ? text.memberTradesNote : text.memberNote} <a data-paper-all-records href="${paperUrl(view)}">${text.allRecords}</a></p>`}`
  container.replaceChildren(section)
  const search = section.querySelector('input[name="search"]') as HTMLInputElement
  const form = section.querySelector('form') as HTMLFormElement
  const body = section.querySelector('tbody') as HTMLTableSectionElement
  const count = section.querySelector('.paper-record-count') as HTMLElement
  const pageStatus = section.querySelector('.paper-page-status') as HTMLElement
  const feedback = section.querySelector('.paper-record-feedback') as HTMLElement
  const previous = section.querySelector('[data-paper-action="previous"]') as HTMLButtonElement
  const next = section.querySelector('[data-paper-action="next"]') as HTMLButtonElement
  const exportButton = section.querySelector('[data-paper-action="export"]') as HTMLButtonElement
  const controls = Object.fromEntries([...section.querySelectorAll<HTMLSelectElement>('select')].map(control => [control.name, control]))
  const controller = new AbortController()
  let page = 1
  let filtered: RecordRow[] = []
  let dialog: ReturnType<typeof openPaperDialog> | undefined

  function control(name: string): HTMLSelectElement { return controls[name] as HTMLSelectElement }

  function render(): void {
    const query = search.value.trim().toLocaleLowerCase()
    filtered = rows.filter(row => (!query || Object.values(row.fields).some(item => item.value.toLocaleLowerCase().includes(query)))
      && choices.every((choice) => {
        const value = control(choice.name).value
        if (!value) return true
        if (choice.name === 'source') return rowActors(row).some(actor => value === actor.kind || value === actorKey(actor))
        return row.categories[choice.name] === value
      })).sort((left, right) => control('sort').value === 'oldest' ? left.time - right.time : right.time - left.time)
    const size = Number(control('pageSize').value)
    const pages = Math.max(1, Math.ceil(filtered.length / size))
    page = Math.min(Math.max(1, page), pages)
    const visible = filtered.slice((page - 1) * size, page * size)
    if (visible.length === 0) {
      body.innerHTML = `<tr><td colspan="${String(text.columns[view].length)}" class="paper-table-empty">${emptyHtml(view, snapshot.account !== null, rows.length > 0, scope)}</td></tr>`
    } else {
      const existing = new Map([...body.querySelectorAll<HTMLTableRowElement>('tr[data-paper-id]')].map(row => [row.dataset.paperId, row]))
      const focused = container.ownerDocument.activeElement as HTMLElement | null
      let cursor = body.firstChild
      for (const row of visible) {
        let element = existing.get(row.id)
        if (element === undefined) {
          element = container.ownerDocument.createElement('tr')
          element.dataset.paperId = row.id
          element.innerHTML = `${columns[view].map(key => `<td>${fieldHtml(row.fields[key] as RecordField)}</td>`).join('')}
            <td><button type="button" data-paper-action="details" data-paper-id="${escape(row.id)}" aria-label="${text.details} ${escape(row.id)}">${text.details}</button></td>`
        } else {
          for (const [index, key] of columns[view].entries()) {
            const cell = element.cells[index] as HTMLTableCellElement
            const html = fieldHtml(row.fields[key] as RecordField)
            if (cell.innerHTML !== html) cell.innerHTML = html
          }
        }
        if (element !== cursor) body.insertBefore(element, cursor)
        cursor = element.nextSibling
      }
      while (cursor !== null) {
        const stale = cursor
        cursor = cursor.nextSibling
        stale.remove()
      }
      if (focused !== null && body.contains(focused) && container.ownerDocument.activeElement !== focused) focused.focus()
    }
    count.textContent = text.count.replace('{count}', String(filtered.length))
    pageStatus.textContent = text.page.replace('{page}', String(page)).replace('{pages}', String(pages))
    previous.disabled = page === 1
    next.disabled = page === pages
    exportButton.disabled = filtered.length === 0
    feedback.textContent = ''
  }

  function showDetails(row: RecordRow): void {
    dialog?.close()
    try {
      const fields = Object.entries(row.fields) as [FieldKey, RecordField][]
      dialog = openPaperDialog(section, text.detailTitle, `<dl class="paper-record-detail">${fields.map(([key, item]) =>
        `<div><dt>${text.fields[key]}</dt><dd>${fieldHtml(item)}</dd></div>`).join('')}</dl>${row.contract === undefined ? '' :
        `<p class="paper-links"><a href="${escape(detailUrl({ ...row.contract, interval: '15m', returnTo: paperUrl(view, scope) }))}">${text.market}</a></p>`}`)
      feedback.textContent = ''
    } catch (_error) {
      feedback.textContent = text.detailError
    }
  }

  section.addEventListener('input', () => { page = 1; render() }, { signal: controller.signal })
  section.addEventListener('change', () => { page = 1; render() }, { signal: controller.signal })
  form.addEventListener('submit', (event) => { event.preventDefault(); page = 1; render() }, { signal: controller.signal })
  section.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest<HTMLButtonElement>('button[data-paper-action]')
    if (button === null) return
    const action = button.dataset.paperAction
    if (action === 'reset') {
      form.reset()
      control('pageSize').value = '10'
      page = 1
      render()
    } else if (action === 'previous' || action === 'next') {
      page += action === 'previous' ? -1 : 1
      render()
    } else if (action === 'export') {
      try {
        const keys = Object.keys((rows[0] as RecordRow).fields) as FieldKey[]
        downloadPaperCsv(container.ownerDocument, `paper-${view}.csv`, [keys.map(key => text.fields[key]),
          ...filtered.map(row => keys.map(key => (row.fields[key] as RecordField).value))])
        feedback.textContent = text.exported.replace('{count}', String(filtered.length))
      } catch (_error) {
        feedback.textContent = text.exportError
      }
    } else if (action === 'details') {
      const row = filtered.find(item => item.id === button.dataset.paperId) as RecordRow
      showDetails(row)
    }
  }, { signal: controller.signal })
  render()
  return {
    update(nextSnapshot): void {
      if (controller.signal.aborted || section.parentElement !== container) return
      snapshot = nextSnapshot
      rows = scopedRecords()
      choices = filters(view, rows)
      for (const choice of choices) {
        const select = control(choice.name)
        const value = select.value
        const label = (select.selectedOptions.item(0) as HTMLOptionElement).label
        const options: (readonly [string, string])[] = [['', text.all], ...choice.options]
        if (!options.some(([option]) => option === value)) options.push([value, label])
        select.innerHTML = options.map(([option, title]) => `<option value="${escape(option)}">${escape(title)}</option>`).join('')
        select.value = value
      }
      render()
    },
    dispose(): void {
      controller.abort()
      dialog?.close()
      section.remove()
    },
  }
}
