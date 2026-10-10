/** 模拟账户的累计表现与本地净值展示。 */
import type { PaperEquityPoint, PaperSnapshot, PaperStatistics } from './paper-types.ts'
import { escapePaperHtml as escape, paperDate, paperMoney, paperNumber } from './paper-ui.ts'
import { paperStatisticsText as text } from './locales/paper-statistics.ts'

type EquityRange = keyof typeof text.ranges
const ranges: readonly EquityRange[] = ['all', '7d', '30d']
const day = 24 * 60 * 60 * 1000

function direction(value: number): string {
  if (value > 0) return 'paper-positive'
  if (value < 0) return 'paper-negative'
  return 'paper-neutral'
}

function cumulative(statistics: PaperStatistics | null, asset: string): string {
  const metric = (label: string, value: string, className = ''): string =>
    `<div class="paper-kpi"><dt>${label}</dt><dd class="${className}">${escape(value)}</dd></div>`
  const items = statistics === null ? text.metrics.map(label => metric(label, text.pending)) : [
    metric(text.metrics[0], paperMoney(statistics.netPnl, asset), direction(statistics.netPnl)),
    metric(text.metrics[1], `${paperNumber(statistics.returnPercent)}%`),
    metric(text.metrics[2], `${paperNumber(statistics.maxDrawdownPercent)}%`),
    metric(text.metrics[3], `${paperNumber(statistics.winRatePercent)}%`),
    metric(text.metrics[4], text.count(paperNumber(statistics.closedTrades, 0))),
    metric(text.metrics[5], statistics.profitFactor === null ? text.unavailable : paperNumber(statistics.profitFactor)),
  ]
  return items.join('')
}

function contractRows(statistics: PaperStatistics | null, asset: string): string {
  return statistics === null || statistics.contracts.length === 0
    ? `<tr><td colspan="3" class="paper-table-empty">${text.contractsEmpty}</td></tr>`
    : statistics.contracts.map(row => `<tr><th scope="row">${escape(row.symbol)}</th>
      <td class="${direction(row.pnl)}">${escape(paperMoney(row.pnl, asset))}</td><td>${escape(text.count(paperNumber(row.trades, 0)))}</td></tr>`).join('')
}

function contractTable(statistics: PaperStatistics | null, asset: string): string {
  return `<section class="data-panel paper-contracts-panel" aria-labelledby="paper-contracts-heading">
    <div class="table-heading"><h2 id="paper-contracts-heading">${text.contracts}</h2></div>
    <div class="table-scroll" role="region" tabindex="0" aria-labelledby="paper-contracts-heading">
      <table class="paper-table paper-contracts-table"><thead><tr>${text.contractColumns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${contractRows(statistics, asset)}</tbody></table></div>
    <p class="paper-note">${text.contractNote}</p></section>`
}

function curve(first: PaperEquityPoint, points: readonly PaperEquityPoint[], asset: string, range: EquityRange): string {
  let last = first
  let low = first.value
  let high = first.value
  for (const point of points) {
    last = point
    low = Math.min(low, point.value)
    high = Math.max(high, point.value)
  }
  const spanTime = last.time - first.time
  const spanValue = high - low
  const coordinate = (point: PaperEquityPoint): { x: string; y: string } => ({
    x: (spanTime === 0 ? 384 : 64 + (point.time - first.time) / spanTime * 640).toFixed(2),
    y: (spanValue === 0 ? 114 : 204 - (point.value - low) / spanValue * 180).toFixed(2),
  })
  const coordinates = points.map(coordinate)
  const endpoint = coordinate(last)
  const lineDirection = direction(last.value - first.value)
  const ticks = spanValue === 0
    ? `<text x="8" y="118">${escape(paperNumber(low))}</text>`
    : `<text x="8" y="28">${escape(paperNumber(high))}</text><text x="8" y="118">${escape(paperNumber(low + spanValue / 2))}</text><text x="8" y="208">${escape(paperNumber(low))}</text>`
  return `<svg class="paper-equity-chart" viewBox="0 0 720 240" role="img" aria-labelledby="paper-equity-title" aria-describedby="paper-equity-description" data-paper-observations="${String(points.length)}">
    <title id="paper-equity-title">${text.equityTitle} · ${text.ranges[range]}</title>
    <desc id="paper-equity-description">${escape(text.equitySummary(paperNumber(points.length, 0), paperDate(first.time), paperDate(last.time), paperMoney(low, asset), paperMoney(high, asset)))}</desc>
    <g class="paper-chart-grid" stroke="currentColor" stroke-width="1"><line x1="64" x2="704" y1="24" y2="24"/><line x1="64" x2="704" y1="114" y2="114"/><line x1="64" x2="704" y1="204" y2="204"/></g>
    <g class="paper-chart-axis">${ticks}<text x="64" y="230">${escape(paperDate(first.time))}</text><text x="704" y="230" text-anchor="end">${escape(paperDate(last.time))}</text></g>
    <polyline class="paper-equity-line ${lineDirection}" points="${coordinates.map(point => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="currentColor" stroke-width="2"/>
    <circle class="${lineDirection}" cx="${endpoint.x}" cy="${endpoint.y}" r="3" fill="currentColor"/>
  </svg><p class="paper-equity-period">${text.observedPeriod} <time datetime="${new Date(first.time).toISOString()}">${escape(paperDate(first.time))}</time> ${text.periodSeparator} <time datetime="${new Date(last.time).toISOString()}">${escape(paperDate(last.time))}</time></p>`
}

function renderEquity(snapshot: PaperSnapshot, range: EquityRange, now: number): string {
  const account = snapshot.account
  if (account === null) return `<div class="paper-empty"><h3>${text.equityEmpty}</h3><p>${text.equityDescription}</p></div>`
  const start = range === 'all' ? null : now - (range === '7d' ? 7 : 30) * day
  const points = snapshot.equity.filter(point => start === null || (point.time >= start && point.time <= now))
    .sort((left, right) => left.time - right.time)
  const first = points[0]
  if (first === undefined) return `<div class="paper-empty"><h3>${range === 'all' ? text.equityEmpty : text.rangeEmpty}</h3><p>${text.equityDescription}</p></div>`
  return curve(first, points, account.asset, range)
}

/**
 * 挂载累计统计和本地SVG净值曲线；快照更新保留区间和按钮节点，不请求接口或访问存储。
 * @param container - 本次统计页面的挂载容器。
 * @param snapshot - 只读账户展示快照。
 * @param now - 外层页面指定的区间参考时间，近7天和近30天包含起止时刻。
 * @returns 更新与幂等卸载句柄；更新可选参考时间省略时沿用前值，卸载后的更新无效且不影响后续挂载。
 */
export function mountPaperStatistics(container: HTMLElement, snapshot: PaperSnapshot, now: number): {
  update: (snapshot: PaperSnapshot, now?: number) => void
  dispose: () => void
} {
  let currentSnapshot = snapshot
  let currentNow = now
  let selectedRange: EquityRange = 'all'
  let disposed = false
  const shell = container.ownerDocument.createElement('div')
  shell.className = 'paper-statistics'
  const statistics = snapshot.account === null ? null : snapshot.statistics
  const asset = snapshot.account === null ? '' : snapshot.account.asset
  const summary = container.ownerDocument.createElement('section')
  summary.className = 'data-panel'
  summary.setAttribute('aria-labelledby', 'paper-statistics-heading')
  summary.innerHTML = `<div class="table-heading"><h2 id="paper-statistics-heading">${text.summary}</h2><span class="count">${text.cumulative}</span></div>
    `
  const metrics = container.ownerDocument.createElement('dl')
  metrics.className = 'paper-metrics paper-statistics-kpis'
  summary.append(metrics)
  const accountStatus = container.ownerDocument.createElement('div')
  accountStatus.className = 'paper-empty'
  accountStatus.innerHTML = `<h3>${text.accountEmpty}</h3><p>${text.accountDescription}</p><a href="#/paper/settings">${text.configureAccount}</a>`
  const statisticsStatus = container.ownerDocument.createElement('div')
  statisticsStatus.className = 'paper-empty'
  statisticsStatus.innerHTML = `<h3>${text.statisticsEmpty}</h3><p>${text.statisticsDescription}</p>`
  shell.append(summary)
  const layout = container.ownerDocument.createElement('div')
  layout.className = 'paper-statistics-layout'
  const panel = container.ownerDocument.createElement('section')
  panel.className = 'data-panel paper-equity-panel'
  panel.setAttribute('aria-labelledby', 'paper-equity-heading')
  panel.innerHTML = `<div class="table-heading"><h2 id="paper-equity-heading">${text.equity}</h2><span class="paper-equity-unit">${escape(asset)}</span></div>`
  const unit = panel.querySelector('.paper-equity-unit') as HTMLElement
  const controls = container.ownerDocument.createElement('div')
  controls.className = 'paper-statistics-ranges'
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', text.rangeLabel)
  const buttons: { element: HTMLButtonElement; range: EquityRange }[] = []
  for (const range of ranges) {
    const element = container.ownerDocument.createElement('button')
    element.type = 'button'
    element.dataset['paperRange'] = range
    element.textContent = text.ranges[range]
    controls.append(element)
    buttons.push({ element, range })
  }
  const note = container.ownerDocument.createElement('p')
  note.className = 'paper-note'
  note.textContent = text.rangeNote
  const chart = container.ownerDocument.createElement('div')
  chart.className = 'paper-equity-content'
  chart.setAttribute('aria-live', 'polite')
  panel.append(chart)
  layout.append(panel)
  layout.insertAdjacentHTML('beforeend', contractTable(statistics, asset))
  const contracts = layout.querySelector('.paper-contracts-table tbody') as HTMLTableSectionElement
  shell.append(layout)
  const renderRange = (): void => {
    for (const button of buttons) button.element.setAttribute('aria-pressed', String(button.range === selectedRange))
    chart.innerHTML = renderEquity(currentSnapshot, selectedRange, currentNow)
  }
  const renderSnapshot = (): void => {
    const account = currentSnapshot.account
    const nextStatistics = account === null ? null : currentSnapshot.statistics
    const nextAsset = account === null ? '' : account.asset
    const status = account === null ? accountStatus : nextStatistics === null ? statisticsStatus : null
    metrics.innerHTML = cumulative(nextStatistics, nextAsset)
    for (const message of [accountStatus, statisticsStatus]) {
      if (message !== status) message.remove()
    }
    if (status !== null && status.parentElement !== summary) summary.append(status)
    unit.textContent = nextAsset
    contracts.innerHTML = contractRows(nextStatistics, nextAsset)
    if (account === null) {
      controls.remove()
      note.remove()
    } else if (controls.parentElement !== panel) {
      panel.insertBefore(controls, chart)
      panel.insertBefore(note, chart)
    }
    renderRange()
  }
  const listeners = buttons.map((button) => {
    const listener = (): void => {
      selectedRange = button.range
      renderRange()
    }
    button.element.addEventListener('click', listener)
    return () => { button.element.removeEventListener('click', listener) }
  })
  renderSnapshot()
  container.replaceChildren(shell)
  return {
    update(nextSnapshot, nextNow = currentNow) {
      if (disposed) return
      currentSnapshot = nextSnapshot
      currentNow = nextNow
      renderSnapshot()
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const removeListener of listeners) removeListener()
      shell.remove()
    },
  }
}
