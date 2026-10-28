/** 模拟账户总览与异步创建表单；资金只使用服务读取后的快照。 */
import { detailUrl } from './detail-navigation.ts'
import { paperAccountText as text } from './locales/paper-account.ts'
import { paperRecordsText } from './locales/paper-records.ts'
import { openPaperDialog } from './paper-dialog.ts'
import { paperUrl } from './paper-navigation.ts'
import type { PaperAccount, PaperAccountDraft, PaperSnapshot } from './paper-types.ts'
import { escapePaperHtml as escape, paperDate, paperMoney, paperNumber, renderPaperActor } from './paper-ui.ts'

type FieldKey = keyof PaperAccountDraft
type Errors = Partial<Record<FieldKey, string>>
interface PreviewRow { readonly id: string; readonly cells: readonly string[] }
type ActivityView = 'positions' | 'orders'
const metricKeys: readonly Exclude<keyof PaperAccount, 'name' | 'asset'>[] = [
  'initialCapital', 'balance', 'equity', 'available', 'margin', 'frozen', 'unrealizedPnl', 'realizedPnl', 'fees', 'funding',
]

function links(): string {
  return `<div class="paper-links"><a href="${paperUrl('overview')}">${text.overviewLink}</a><a href="#/contracts">${text.marketLink}</a></div>`
}

function contractLink(record: { product: 'usdm' | 'coinm'; symbol: string }): string {
  const href = detailUrl({ ...record, interval: '15m', returnTo: paperUrl('overview') })
  return `<a data-account-contract href="${escape(href)}">${escape(record.symbol)}</a>`
}

function preview(view: 'positions' | 'orders' | 'trades', columns: readonly string[], rows: readonly PreviewRow[], hasAccount: boolean, tabbed = false): string {
  const titles = { positions: text.positions, orders: text.orders, trades: text.trades }
  const labels = { positions: text.positionsLink, orders: text.ordersLink, trades: text.tradesLink }
  const emptyTitles = { positions: text.emptyPositions, orders: text.emptyOrders, trades: text.emptyTrades }
  const descriptions = hasAccount
    ? { positions: text.noPositions, orders: text.noOrders, trades: text.noTrades }
    : { positions: text.emptyPositionsDescription, orders: text.emptyOrdersDescription, trades: text.emptyTradesDescription }
  const content = rows.length > 0
    ? `<div class="table-scroll" tabindex="0" role="region" aria-labelledby="paper-${view}-heading"><table class="paper-table paper-overview-table"><thead><tr>${columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr data-account-record="${escape(row.id)}">${row.cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<div class="paper-preview"><h3>${emptyTitles[view]}</h3><p>${descriptions[view]}</p></div>`
  return `<section class="${tabbed ? 'paper-account-panel' : 'data-panel'}" data-account-preview="${view}" ${tabbed ? `role="tabpanel" id="paper-${view}-panel" aria-labelledby="paper-${view}-tab"${view === 'orders' ? ' hidden' : ''}` : `aria-labelledby="paper-${view}-heading"`}><div class="table-heading"><h2 id="paper-${view}-heading">${titles[view]}</h2><a href="${paperUrl(view)}">${labels[view]}</a></div>${content}</section>`
}

function pnlClass(value: number): string {
  return value > 0 ? 'paper-positive' : value < 0 ? 'paper-negative' : ''
}

function overview(snapshot: PaperSnapshot, draft: PaperAccountDraft | null): string {
  const account = snapshot.account
  const metrics = metricKeys.map((key) => {
    const signed = key === 'unrealizedPnl' || key === 'realizedPnl' || key === 'funding'
    const tone = account !== null && signed ? pnlClass(account[key]) : ''
    return `<div><dt>${text.metrics[key]}</dt><dd data-account-metric="${key}" class="${tone}">${account === null ? text.placeholder : escape(paperMoney(account[key], account.asset))}</dd></div>`
  }).join('')
  const positions = snapshot.positions.slice(0, 5).map(record => ({ id: record.id, cells: [contractLink(record), text.sides[record.side],
    escape(paperMoney(record.quantity, record.quantityAsset)), escape(paperMoney(record.entryPrice, record.priceAsset)),
    escape(paperMoney(record.markPrice, record.priceAsset)),
    `<span class="${pnlClass(record.unrealizedPnl)}">${escape(paperMoney(record.unrealizedPnl, record.pnlAsset))}</span>`,
    escape(paperMoney(record.margin, record.marginAsset)), `${paperNumber(record.leverage, 0)} ${paperRecordsText.leverageSuffix}`,
    renderPaperActor(record.actor)] }))
  const orders = snapshot.orders.filter(record => record.status === 'new' || record.status === 'partial').slice(0, 5)
    .map(record => ({ id: record.id, cells: [
      contractLink(record), text.sides[record.side], paperRecordsText.orderType[record.type],
      record.price === null ? text.marketPrice : escape(paperMoney(record.price, record.priceAsset)),
      escape(paperMoney(record.quantity, record.quantityAsset)), escape(paperMoney(record.filled, record.quantityAsset)),
      paperRecordsText.orderStatus[record.status],
      renderPaperActor(record.actor)] }))
  const trades = [...snapshot.closedTrades].sort((left, right) => right.closedAt - left.closedAt).slice(0, 5)
    .map(record => ({ id: record.id, cells: [
      escape(paperDate(record.closedAt)), contractLink(record), text.sides[record.side],
      escape(paperMoney(record.quantity, record.quantityAsset)), escape(paperMoney(record.exitPrice, record.priceAsset)),
      `<span class="${pnlClass(record.netPnl)}">${escape(paperMoney(record.netPnl, record.pnlAsset))}</span>`,
      escape(paperMoney(record.fee, record.feeAsset))] }))
  return `<section class="data-panel" aria-labelledby="paper-account-heading"><div class="table-heading"><h2 id="paper-account-heading">${text.summary}</h2><span class="count">${account === null ? text.notCreated : escape(account.name)}</span></div>
    <dl class="paper-metrics">${metrics}</dl>${account === null ? `<div class="paper-empty"><h3>${text.emptyTitle}</h3><p>${text.emptyDescription}</p></div>` : ''}
    ${draft === null ? '' : `<p class="paper-note">${account === null ? text.draftSaved : text.accountDraftSaved}</p>`}
    <div class="paper-settings-footer"><a data-account-settings href="${paperUrl('settings')}">${text.settings}</a>${links()}</div></section>
    <section class="data-panel paper-account-activity" aria-label="${text.activity}"><div class="paper-account-tabs" role="tablist" aria-label="${text.activity}">
      <button type="button" role="tab" id="paper-positions-tab" aria-controls="paper-positions-panel" aria-selected="true" tabindex="0" data-account-tab="positions">${text.positionTab(snapshot.positions.length)}</button>
      <button type="button" role="tab" id="paper-orders-tab" aria-controls="paper-orders-panel" aria-selected="false" tabindex="-1" data-account-tab="orders">${text.orderTab(snapshot.orders.filter(record => record.status === 'new' || record.status === 'partial').length)}</button>
    </div>${preview('positions', text.positionColumns, positions, account !== null, true)}${preview('orders', text.orderColumns, orders, account !== null, true)}</section>
    ${preview('trades', text.tradeColumns, trades, account !== null)}<p class="paper-note">${text.previewNote}</p>`
}

function field(key: FieldKey, control: string): string {
  return `<label class="paper-field"><span>${text.fields[key].label}</span>${control}<span class="paper-field-error" id="paper-error-${key}"></span></label>`
}

function settings(snapshot: PaperSnapshot, draft: PaperAccountDraft | null): string {
  return `<section class="data-panel" aria-labelledby="paper-settings-heading"><div class="table-heading"><h2 id="paper-settings-heading">${text.settingsTitle}</h2></div>
    <p class="paper-settings-description">${snapshot.account === null ? text.settingsDescription : text.accountSettingsDescription}</p><p class="paper-note">${text.tradingRulesNote}</p><p class="paper-note">${text.sessionNote}</p>
    <form class="paper-account-form" novalidate>${field('name', `<input name="name" type="text" required value="${draft === null ? '' : escape(draft.name)}" placeholder="${text.fields.name.placeholder}" aria-describedby="paper-error-name">`)}
    ${field('initialCapital', `<input name="initialCapital" type="number" min="${String(Number.MIN_VALUE)}" step="any" required value="${draft === null ? '' : escape(String(draft.initialCapital))}" placeholder="${text.fields.initialCapital.placeholder}" aria-describedby="paper-error-initialCapital">`)}
    ${field('asset', `<select name="asset" required aria-describedby="paper-error-asset"><option value="USDT"${draft?.asset === 'USDC' ? '' : ' selected'}>USDT</option><option value="USDC"${draft?.asset === 'USDC' ? ' selected' : ''}>USDC</option></select>`)}
    <p class="paper-note">${text.capitalUnit}</p><p class="paper-form-status" role="status" aria-live="polite">${draft === null ? '' : snapshot.account === null ? text.draftSaved : text.accountDraftSaved}</p>
    <div class="paper-form-actions"><button type="submit"${snapshot.account === null ? '' : ' disabled'}>${text.create}</button><button type="button" data-account-action="clear">${text.clear}</button></div></form>${links()}</section>`
}

/**
 * 挂载总览或创建表单；创建成功后仍由调用方读取并更新真实账户快照。
 * @param container - 当前栏目容器，本模块只移除自己挂载的节点。
 * @param view - 总览或模拟设置栏目。
 * @param snapshot - 账户与交易记录的展示快照。
 * @param draft - 当前网页会话中已保存的配置草稿。
 * @param onSaveDraft - 用户确认保存或清空后的草稿回调，null 表示只清空草稿。
 * @param onCreateAccount - 提交创建并重新读取服务快照；失败时拒绝Promise。
 * @returns 保留总览页签、表格滚动和表单焦点的快照更新与幂等卸载方法。
 */
export function mountPaperAccount(container: HTMLElement, view: 'overview' | 'settings', snapshot: PaperSnapshot,
  draft: PaperAccountDraft | null, onSaveDraft: (draft: PaperAccountDraft | null) => void,
  onCreateAccount: (draft: PaperAccountDraft) => Promise<void>,
): { update(this: void, next: PaperSnapshot): void; dispose(this: void): void } {
  const surface = container.ownerDocument.createElement('div')
  surface.className = 'paper-account'
  surface.innerHTML = view === 'overview' ? overview(snapshot, draft) : settings(snapshot, draft)
  container.append(surface)
  const events = new AbortController()
  if (view === 'overview') {
    const tablist = surface.querySelector('[role="tablist"]') as HTMLElement
    const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[data-account-tab]')]
    const selectTab = (selected: ActivityView, focus = false) => {
      for (const tab of tabs) {
        const active = tab.dataset['accountTab'] === selected
        tab.setAttribute('aria-selected', String(active))
        tab.tabIndex = active ? 0 : -1
        ;(surface.querySelector(`[data-account-preview="${tab.dataset['accountTab']}"]`) as HTMLElement).hidden = !active
        if (active && focus) tab.focus({ preventScroll: true })
      }
    }
    tablist.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return
      const selected = event.target.closest<HTMLButtonElement>('[data-account-tab]')?.dataset['accountTab']
      if (selected === 'positions' || selected === 'orders') selectTab(selected)
    }, { signal: events.signal })
    tablist.addEventListener('keydown', (event) => {
      const index = tabs.findIndex(tab => tab === event.target)
      if (index < 0) return
      let next: number
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = tabs.length - 1
      else return
      event.preventDefault()
      selectTab(tabs[next]?.dataset['accountTab'] === 'orders' ? 'orders' : 'positions', true)
    }, { signal: events.signal })
    return {
      update(next) {
        if (events.signal.aborted) return
        const replacement = container.ownerDocument.createElement('div')
        replacement.innerHTML = overview(next, draft)
        for (const tab of tabs) tab.textContent = (replacement.querySelector(`[data-account-tab="${tab.dataset['accountTab']}"]`) as HTMLElement).textContent
        ;(surface.querySelector('.count') as HTMLElement).textContent = (replacement.querySelector('.count') as HTMLElement).textContent
        for (const metric of surface.querySelectorAll<HTMLElement>('[data-account-metric]')) {
          const nextMetric = replacement.querySelector(`[data-account-metric="${metric.dataset['accountMetric']}"]`) as HTMLElement
          metric.textContent = nextMetric.textContent
          metric.className = nextMetric.className
        }
        const currentEmpty = surface.querySelector('.paper-empty')
        const nextEmpty = replacement.querySelector('.paper-empty')
        if (currentEmpty === null && nextEmpty !== null) (surface.querySelector('.paper-metrics') as HTMLElement).after(nextEmpty)
        else if (nextEmpty === null) currentEmpty?.remove()
        const note = surface.querySelector('section > .paper-note')
        if (note !== null) note.textContent = (replacement.querySelector('section > .paper-note') as HTMLElement).textContent
        for (const preview of surface.querySelectorAll<HTMLElement>('[data-account-preview]')) {
          const selector = `[data-account-preview="${preview.dataset['accountPreview']}"]`
          const currentContent = preview.lastElementChild as HTMLElement
          const nextContent = (replacement.querySelector(selector) as HTMLElement).lastElementChild as HTMLElement
          if (currentContent.className !== nextContent.className) currentContent.replaceWith(nextContent)
          else if (currentContent.innerHTML !== nextContent.innerHTML) {
            const scrollLeft = currentContent.scrollLeft
            const scrollTop = currentContent.scrollTop
            const focused = currentContent.querySelector<HTMLAnchorElement>('a:focus')
            const href = focused?.getAttribute('href')
            const recordId = focused?.closest<HTMLTableRowElement>('tr')?.dataset['accountRecord']
            currentContent.innerHTML = nextContent.innerHTML
            if (href !== undefined) [...currentContent.querySelectorAll<HTMLAnchorElement>('a')].find(link =>
              link.closest<HTMLTableRowElement>('tr')?.dataset['accountRecord'] === recordId && link.getAttribute('href') === href)?.focus({ preventScroll: true })
            currentContent.scrollLeft = scrollLeft
            currentContent.scrollTop = scrollTop
          }
        }
      },
      dispose() { events.abort(); surface.remove() },
    }
  }
  const form = surface.querySelector('form') as HTMLFormElement
  const status = form.querySelector('[role="status"]') as HTMLElement
  const clear = form.querySelector('[data-account-action="clear"]') as HTMLButtonElement
  const create = form.querySelector('[type="submit"]') as HTMLButtonElement
  let pending = false
  const hasAccount = () => snapshot.account !== null
  const updateButtons = () => { create.disabled = pending || snapshot.account !== null; clear.disabled = pending }
  const control = (key: FieldKey) => form.querySelector(`[name="${key}"]`) as HTMLInputElement | HTMLSelectElement
  const showErrors = (errors: Errors) => {
    for (const key of ['name', 'initialCapital', 'asset'] as const) {
      const message = errors[key]
      const error = form.querySelector(`#paper-error-${key}`) as HTMLElement
      error.textContent = message ?? ''
      if (message === undefined) control(key).removeAttribute('aria-invalid')
      else control(key).setAttribute('aria-invalid', 'true')
    }
  }
  const submit = async (event: Event) => {
    event.preventDefault()
    if (pending || hasAccount()) return
    const name = control('name').value.trim()
    const rawCapital = control('initialCapital').value.trim()
    const initialCapital = Number(rawCapital)
    const rawAsset = control('asset').value
    const asset = rawAsset === 'USDC' ? 'USDC' : 'USDT'
    const errors: Errors = {}
    if (name.length < 1 || name.length > 40) errors.name = text.fields.name.error
    if (rawCapital === '' || !Number.isFinite(initialCapital) || initialCapital <= 0) errors.initialCapital = text.fields.initialCapital.error
    if (rawAsset !== 'USDT' && rawAsset !== 'USDC') errors.asset = text.fields.asset.error
    showErrors(errors)
    if (Object.keys(errors).length > 0) {
      status.textContent = text.invalid
      const firstInvalid = form.querySelector('[aria-invalid="true"]') as HTMLElement
      firstInvalid.focus()
      return
    }
    const nextDraft: PaperAccountDraft = { name, initialCapital, asset }
    onSaveDraft(nextDraft)
    control('name').value = name
    pending = true
    updateButtons()
    status.textContent = text.creating
    try {
      await onCreateAccount(nextDraft)
      if (!events.signal.aborted) status.textContent = snapshot.account === null ? text.verifying : text.created
    } catch (error) {
      if (!events.signal.aborted) status.textContent = text.createFailed(error instanceof Error ? error.message : String(error))
    } finally {
      pending = false
      if (!events.signal.aborted) updateButtons()
    }
  }
  let dialog: ReturnType<typeof openPaperDialog> | null = null
  let removeDialogListeners = () => {}
  const closeDialog = () => { removeDialogListeners(); dialog?.close(); dialog = null }
  const openClear = () => {
    closeDialog()
    dialog = openPaperDialog(surface, text.clearTitle, `<p>${text.clearDescription}</p><div class="paper-form-actions"><button type="button" data-account-action="cancel-clear">${text.cancelClear}</button><button type="button" data-account-action="confirm-clear">${text.confirmClear}</button></div>`)
    const cancel = dialog.element.querySelector('[data-account-action="cancel-clear"]') as HTMLButtonElement
    const confirm = dialog.element.querySelector('[data-account-action="confirm-clear"]') as HTMLButtonElement
    const confirmClear = () => {
      if (!confirm.isConnected) { closeDialog(); return }
      onSaveDraft(null)
      control('name').value = ''
      control('initialCapital').value = ''
      control('asset').value = 'USDT'
      showErrors({})
      status.textContent = text.draftCleared
      closeDialog()
    }
    cancel.addEventListener('click', closeDialog)
    confirm.addEventListener('click', confirmClear)
    removeDialogListeners = () => { cancel.removeEventListener('click', closeDialog); confirm.removeEventListener('click', confirmClear) }
  }
  form.addEventListener('submit', (event) => { void submit(event) }, { signal: events.signal })
  clear.addEventListener('click', openClear, { signal: events.signal })
  return {
    update(next) {
      if (events.signal.aborted) return
      const previousAccount = snapshot.account
      snapshot = next
      const description = surface.querySelector('.paper-settings-description') as HTMLElement
      description.textContent = snapshot.account === null ? text.settingsDescription : text.accountSettingsDescription
      if (previousAccount === null && snapshot.account !== null && !pending) status.textContent = text.created
      updateButtons()
    },
    dispose() { events.abort(); closeDialog(); surface.remove() },
  }
}
