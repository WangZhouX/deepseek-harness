/** 指标目录、版本化偏好和计算结果的紧凑浏览器控件。 */
import type { IndicatorInstance, IndicatorKind, IndicatorPreferences, IndicatorResult, IndicatorRuntimeConfig, IndicatorSeriesKey, IndicatorSummary } from '../indicators/types.ts'
import { createIndicatorInstance, indicatorDefinitions, indicatorName } from './indicator-catalog.ts'
import { defaultIndicatorPreferences, validateIndicatorPreferences } from './indicator-preferences.ts'
import { indicatorParameterRange } from './indicator-parameters.ts'
import { indicatorText } from './locales/indicators.ts'

/** 控件读取已解析配置并通过回调发布完整偏好。 */
export interface IndicatorControlsOptions {
  readonly config: IndicatorRuntimeConfig
  readonly preferences: IndicatorPreferences
  readonly storageError?: string | null
  /**
   * 返回false时设置仍生效，控件提示本地保存受限。
   * @param next - 独立复制的完整偏好。
   * @returns 是否已经保存至本地。
   */
  readonly onChange: (next: IndicatorPreferences) => boolean
}

/** 详情页负责将计算结果和当前十字线时间交给控件。 */
export interface IndicatorControls {
  /**
   * 更新计算结果；缺少的指标显示等待状态。
   * @param results - 当前合约与周期的完整计算结果。
   */
  setResults(results: readonly IndicatorResult[]): void
  /**
   * 使用毫秒开盘时间定位数值；null恢复最新值。
   * @param time - 当前十字线柱的毫秒开盘时间。
   * @param knownAt - 所选基础柱截至当前的可知时刻；省略时采用开盘时间或当前时间。
   */
  setCrosshair(time: number | null, knownAt?: number): void
  /** 移除控件和事件；之后的结果更新不再显示。 */
  dispose(): void
}

type Category = 'added' | 'all' | 'favorites' | 'featured' | 'classic'
const ui = indicatorText.ui
const paneKinds = new Set(indicatorDefinitions.filter(item => item.placement === 'pane').map(item => item.kind))
function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
function number(value: number): string { return value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 }) }
function button(attributes: string, label: string, disabled = false): string {
  return `<button type="button" ${attributes}${disabled ? ' disabled' : ''}>${escapeHtml(label)}</button>`
}
function copy(preferences: IndicatorPreferences): IndicatorPreferences {
  return { ...preferences, chart: { ...preferences.chart }, favorites: [...preferences.favorites],
    indicators: preferences.indicators.map(item => ({ ...item,
      parameters: { ...item.parameters }, colors: [...item.colors] }) as IndicatorInstance) }
}

/**
 * 挂载顶栏入口、按需打开的指标管理与独立设置草稿；存储失败不撤销当前设置。
 * @param container - 分钟周期栏中的独占容器。
 * @param options - 已解析资源限制、初始偏好和同步变更回调。
 * @returns 更新计算结果、十字线及释放事件的控制器。
 */
export function mountIndicatorControls(container: HTMLElement, options: IndicatorControlsOptions): IndicatorControls {
  const events = new AbortController()
  let preferences = copy(options.preferences)
  let results: readonly IndicatorResult[] = []
  let crosshair: number | null = null
  let decisionTime: number | null = null
  let dialog: 'catalog' | 'settings' | null = null
  let category: Category = 'all'
  let search = ''
  let draft = copy(preferences)
  let selected: 'chart' | IndicatorKind = 'chart'
  let error = ''
  let storageMessage = options.storageError ?? ''
  let disposed = false
  let returnFocus = '[data-action="settings"]'

  function element(selector: string): HTMLElement { return container.querySelector<HTMLElement>(selector) as HTMLElement }

  function publish(next: IndicatorPreferences): void {
    preferences = copy(next)
    storageMessage = options.onChange(copy(preferences)) ? '' : ui.storageLimited
  }
  function date(time: number): string {
    return new Date(time).toLocaleString('zh-CN', { hour12: false, ...(preferences.chart.timezone === 'utc' ? { timeZone: 'UTC' } : {}) })
  }
  function values(kind: IndicatorKind): string {
    const result = results.find(item => item.kind === kind)
    if (result === undefined) return ui.waiting
    const parts: string[] = []
    if (result.status !== 'ready') parts.push(ui.statuses[result.status])
    if (result.reason !== null) parts.push(indicatorText.reasons[result.reason])
    let provisional = false
    const cutoff = decisionTime ?? crosshair ?? Date.now()
    const summaries = new Map<IndicatorSeriesKey, IndicatorSummary>()
    for (const summary of result.summaries ?? []) {
      if (summary.observedAt > cutoff) continue
      const existing = summaries.get(summary.key)
      if (existing === undefined || summary.observedAt > existing.observedAt) summaries.set(summary.key, summary)
    }
    for (const series of result.series) {
      if (summaries.has(series.key)) continue
      const retrospective = result.kind === 'swing-volume-profile' && (series.key === 'regression' || series.key === 'poc')
      const points = retrospective ? series.points.filter(point => point.confirmedAt <= cutoff) : series.points
      const point = crosshair === null ? points.at(-1) : points.find(item => item.openTime === crosshair)
      parts.push(`${indicatorText.series[series.key]} ${point === undefined ? '—' : number(point.value)}${point !== undefined && result.unit !== null && series.key !== 'squeeze-state' ? ` ${result.unit}` : ''}`)
      if (point !== undefined && point.confirmedAt > Date.now()) provisional = true
    }
    const direction = crosshair === null ? result.directions.at(-1) : result.directions.find(item => item.openTime === crosshair)
    if (direction !== undefined) {
      parts.push(direction.value === 'up' ? ui.long : ui.short)
      if (direction.confirmedAt > Date.now()) provisional = true
    }
    const candleTime = crosshair
    const candle = candleTime === null ? result.candles.at(-1)
      : result.candles.find(item => item.candle.openTime <= candleTime && item.candle.closeTime >= candleTime)
    if (candle !== undefined) {
      parts.push(`${ui.open} ${number(candle.candle.open)} / ${ui.high} ${number(candle.candle.high)} / ${ui.low} ${number(candle.candle.low)} / ${ui.closePrice} ${number(candle.candle.close)}`)
      if (candle.confirmedAt > Date.now()) provisional = true
    }
    const regions = result.regions.filter(item => crosshair === null || (item.from <= crosshair && item.to >= crosshair))
    for (const region of regions) {
      const direction = result.kind === 'ichimoku' ? region.direction === 'up' ? ui.longCloud : ui.shortCloud
        : region.direction === 'up' ? ui.long : ui.short
      const status = result.kind === 'ichimoku' ? '' : ` ${ui.regionStatuses[region.status]}`
      parts.push(`${direction} ${number(region.lower)}–${number(region.upper)}${status}`)
      if (region.confirmedAt > Date.now()) provisional = true
    }
    for (const summary of summaries.values()) {
      parts.push(`${indicatorText.series[summary.key]} ${number(summary.value)}${summary.unit === null ? '' : ` ${summary.unit}`}`)
    }
    const knownMarkers = (result.markers ?? []).filter(marker => marker.confirmedAt <= cutoff
      && (crosshair === null || marker.openTime === crosshair))
    const markers = crosshair === null ? knownMarkers.slice(-1) : knownMarkers
    for (const marker of markers) {
      parts.push(`${indicatorText.annotations[marker.labelKey]} ${number(marker.value)} · ${indicatorText.confirmed} ${date(marker.confirmedAt)}`)
    }
    const knownSegments = (result.segments ?? []).filter(segment => segment.confirmedAt <= cutoff
      && (crosshair === null || (segment.from <= crosshair && segment.to >= crosshair)))
    const segments = crosshair === null ? knownSegments.slice(-1) : knownSegments
    for (const segment of segments) {
      parts.push(`${indicatorText.annotations[segment.labelKey]} ${number(segment.fromValue)}–${number(segment.toValue)} · ${indicatorText.confirmed} ${date(segment.confirmedAt)}`)
    }
    for (const zone of result.zones ?? []) {
      if (zone.confirmedAt > cutoff) continue
      const status = zone.status === 'invalidated' && zone.to <= cutoff ? 'invalidated' : 'active'
      const strength = zone.updatedAt <= cutoff ? ` · ${ui.strength} ${zone.strength}` : ''
      parts.push(`${indicatorText.annotations[zone.kind]} ${number(zone.lower)}–${number(zone.upper)} ${ui.zoneStatuses[status]}${strength}`)
    }
    for (const row of result.structure ?? []) {
      const point = crosshair === null ? row.points.filter(point => point.confirmedAt <= cutoff).at(-1)
        : row.points.find(point => point.openTime === crosshair && point.confirmedAt <= cutoff)
      const value = row.status !== 'ready' ? ui.statuses[row.status] : point === undefined ? ui.waiting
        : point.trend === 'up' ? ui.long : point.trend === 'down' ? ui.short : ui.neutral
      parts.push(`${ui.periods[row.interval]} ${value}`)
    }
    if (provisional) parts.push(ui.provisional)
    if (result.anchorTime !== null) parts.push(`${ui.anchor} ${date(result.anchorTime)}`)
    return parts.length === 0 ? '—' : parts.join(' · ')
  }
  function renderValues(): void {
    for (const node of container.querySelectorAll<HTMLElement>('[data-values]')) {
      node.textContent = values(node.dataset.values as IndicatorKind)
    }
  }
  function rows(): string {
    if (preferences.indicators.length === 0) return `<p class="indicator-empty">${ui.empty}</p>`
    const panes = preferences.indicators.filter(item => paneKinds.has(item.kind))
    const query = search.trim().toLocaleLowerCase()
    const entries = preferences.indicators.filter(item => query === '' || indicatorDefinitions.some(definition => definition.kind === item.kind
      && `${definition.name} ${item.kind} ${definition.aliases.join(' ')}`.toLocaleLowerCase().includes(query)))
    if (entries.length === 0) return `<p class="indicator-empty">${ui.noMatches}</p>`
    return entries.map((item) => {
      const index = panes.indexOf(item)
      const ordering = index < 0 ? '' : `${button(`data-up="${item.kind}"`, ui.up, index === 0)}${button(`data-down="${item.kind}"`, ui.down, index === panes.length - 1)}`
      return `<div class="indicator-row${item.visible ? '' : ' is-hidden'}" data-indicator-row="${item.kind}">
      ${button(`data-settings="${item.kind}" class="indicator-name"`, indicatorName(item.kind))}
      <span class="indicator-parameters">${escapeHtml(Object.values(item.parameters).join(' / '))}</span>
      <span class="indicator-values" data-values="${item.kind}">${escapeHtml(values(item.kind))}</span>
      <span class="indicator-row-actions">${button(`data-hide="${item.kind}"`, item.visible ? ui.hide : ui.show)}
      ${ordering}${button(`data-remove="${item.kind}"`, ui.remove)}</span></div>`
    }).join('')
  }
  function catalogRows(): string {
    if (category === 'added') return `<div class="indicator-added" aria-label="${ui.added}">${rows()}</div>`
    const query = search.trim().toLocaleLowerCase()
    const entries = indicatorDefinitions.filter(item => (category === 'all' || (category === 'favorites' ? preferences.favorites.includes(item.id) : item.category === category))
      && (query === '' || `${item.name} ${item.id} ${item.aliases.join(' ')}`.toLocaleLowerCase().includes(query)))
    if (entries.length === 0) return `<p class="indicator-empty">${ui.noMatches}</p>`
    return entries.map((item) => {
      const favorite = preferences.favorites.includes(item.id)
      const added = preferences.indicators.some(instance => instance.kind === item.kind)
      const detail = item.reason ?? item.description
      return `<div class="indicator-catalog-row" data-catalog-row="${item.id}">
        ${button(`data-favorite="${item.id}" aria-pressed="${favorite}" aria-label="${favorite ? ui.unfavorite : ui.favorite} ${escapeHtml(item.name)}" class="indicator-star"`, favorite ? '★' : '☆')}
        <div><strong>${escapeHtml(item.name)}</strong>${detail === null ? '' : `<small>${escapeHtml(detail)}</small>`}</div>
        ${button(`data-add="${item.id}"`, added ? ui.addedLabel : item.kind === null ? ui.availability[item.availability] : ui.add, added || item.kind === null)}</div>`
    }).join('')
  }
  function catalog(): string {
    return `<div class="indicator-dialog-backdrop"><section class="indicator-dialog indicator-catalog" role="dialog" aria-modal="true" aria-label="${ui.catalog}">
      <header><h2>${ui.catalog}</h2>${button('data-action="close"', ui.close)}</header>
      <label class="indicator-search">${ui.search}<input type="search" data-search value="${escapeHtml(search)}" autocomplete="off"></label>
      <nav class="indicator-tabs" aria-label="${ui.categories}">${(['added', 'favorites', 'all', 'featured', 'classic'] as const).map(item =>
        button(`data-category="${item}" aria-pressed="${category === item}"`, ui[item])).join('')}</nav>
      <div class="indicator-catalog-list">${catalogRows()}</div></section></div>`
  }
  function colorField(key: string, label: string, value: string): string {
    return `<label class="indicator-field"><span>${escapeHtml(label)}</span><input type="color" ${key} value="${value}"></label>`
  }
  function chartFields(): string {
    const chart = draft.chart
    const colorKeys = ['background', 'gridColor', 'upColor', 'downColor', 'crosshairColor', 'axisTextColor'] as const
    return `<fieldset><legend>${ui.chart}</legend><label class="indicator-field"><span>${ui.timezone}</span><select data-chart="timezone">
      <option value="utc"${chart.timezone === 'utc' ? ' selected' : ''}>${ui.utc}</option><option value="local"${chart.timezone === 'local' ? ' selected' : ''}>${ui.local}</option></select></label>
      ${colorKeys.map(key => colorField(`data-chart="${key}"`, ui[key], chart[key])).join('')}
      ${(['showVerticalGrid', 'showHorizontalGrid'] as const).map(key => `<label class="indicator-field"><span>${ui[key]}</span><input type="checkbox" data-chart="${key}"${chart[key] ? ' checked' : ''}></label>`).join('')}</fieldset>`
  }
  function indicatorFields(): string {
    const instance = draft.indicators.find(item => item.kind === selected) as IndicatorInstance
    const parameters = Object.entries(instance.parameters).map(([key, value]) => {
      const range = indicatorParameterRange(key)
      let input: string
      if (key === 'peerSymbol') {
        input = `<input type="text" data-parameter="${key}" value="${escapeHtml(String(value))}" maxlength="80" pattern="[A-Z0-9_]{1,80}" autocomplete="off">`
      } else if (key === 'momentum') {
        input = `<select data-parameter="${key}">${(['mfi', 'rsi'] as const).map(momentum => `<option value="${momentum}"${momentum === value ? ' selected' : ''}>${ui.momentums[momentum]}</option>`).join('')}</select>`
      } else if (key === 'minutes') {
        input = `<select data-parameter="${key}">${([15, 30, 60, 120, 240] as const).map(minutes => `<option value="${minutes}"${minutes === value ? ' selected' : ''}>${ui.minutes[minutes]}</option>`).join('')}</select>`
      } else if (typeof value === 'string') {
        const periods = instance.kind === 'previous-levels' || instance.kind === 'pivots' || instance.kind === 'key-levels'
          ? ['1d', '1w', '1M'] : ['1h', '4h', '1d', '1w', '1M']
        input = `<select data-parameter="${key}">${periods.map(period => `<option value="${period}"${period === value ? ' selected' : ''}>${ui.periods[period]}</option>`).join('')}</select>`
      } else input = `<input type="number" data-parameter="${key}" value="${value}" min="${range.min}" max="${range.max}" step="${range.step}">`
      return `<label class="indicator-field"><span>${ui.parameterNames[key]}</span>${input}</label>`
    }).join('')
    return `<fieldset><legend>${ui.parameters}</legend>${parameters === '' ? `<p class="indicator-muted">${ui.noParameters}</p>` : parameters}</fieldset>
      <fieldset><legend>${ui.colors}</legend>${instance.colors.flatMap((color, index) => ui.colorNames[instance.kind].slice(index, index + 1)
        .map(label => colorField(`data-color="${index}"`, label, color))).join('')}
      <label class="indicator-field"><span>${ui.lineWidth}</span><select data-line-width>${[1, 2, 3, 4].map(width => `<option value="${width}"${width === instance.lineWidth ? ' selected' : ''}>${width}</option>`).join('')}</select></label></fieldset>`
  }
  function settings(): string {
    return `<div class="indicator-dialog-backdrop"><section class="indicator-dialog indicator-settings" role="dialog" aria-modal="true" aria-label="${ui.settings}">
      <header><h2>${ui.settings}</h2>${button('data-action="cancel"', ui.close)}</header><div class="indicator-settings-body">
      <nav class="indicator-settings-nav" aria-label="${ui.settingsItems}">${button(`data-select="chart" aria-current="${selected === 'chart'}"`, ui.chart)}
      <span>${ui.added}</span>${draft.indicators.map(item => button(`data-select="${item.kind}" aria-current="${selected === item.kind}"`, indicatorName(item.kind))).join('')}</nav>
      <div class="indicator-settings-fields"><h3>${selected === 'chart' ? ui.chart : indicatorName(selected)}</h3>${selected === 'chart' ? chartFields() : indicatorFields()}</div></div>
      <p class="indicator-validation" role="alert">${escapeHtml(error)}</p><footer>
      ${button('data-action="reset"', ui.reset)}${button('data-action="cancel"', ui.cancel)}${button('data-action="save" class="indicator-save"', ui.save)}</footer></section></div>`
  }
  function render(): void {
    container.classList.add('indicator-controls')
    container.innerHTML = `<div class="indicator-toolbar">${button('data-action="catalog"', ui.catalog)}${button('data-action="settings"', ui.settings)}
      <span class="indicator-storage" role="status">${escapeHtml(storageMessage)}</span></div>
      ${dialog === 'catalog' ? catalog() : dialog === 'settings' ? settings() : ''}`
  }
  function close(): void {
    dialog = null
    render()
    element(returnFocus).focus()
  }
  function open(kind: 'catalog' | 'settings', selection: 'chart' | IndicatorKind = 'chart'): void {
    returnFocus = `[data-action="${selection === 'chart' ? kind : 'catalog'}"]`
    dialog = kind
    selected = selection
    draft = copy(preferences)
    error = ''
    render()
    element(kind === 'catalog' ? 'input[data-search]' : '[data-select="chart"]').focus()
  }
  function replaceDraft(instance: IndicatorInstance): void {
    draft = { ...draft, indicators: draft.indicators.map(item => item.kind === instance.kind ? instance : item) }
  }
  function handleClick(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return
    if (event.target.classList.contains('indicator-dialog-backdrop')) { close(); return }
    const target = event.target.closest<HTMLButtonElement>('button')
    if (target === null || target.disabled) return
    const data = target.dataset
    if (data.action === 'catalog' || data.action === 'settings') { open(data.action); return }
    if (data.action === 'close' || data.action === 'cancel') { close(); return }
    if (data.action === 'save') {
      let next: IndicatorPreferences
      try { next = validateIndicatorPreferences(draft) }
      catch (_error) { error = ui.invalid; render(); return }
      publish(next)
      close()
      return
    }
    if (data.action === 'reset') {
      if (selected === 'chart') draft = { ...draft, chart: defaultIndicatorPreferences().chart }
      else replaceDraft(createIndicatorInstance(selected))
      error = ''
      render()
      return
    }
    if (data.category !== undefined) { category = data.category as Category; render(); return }
    if (data.favorite !== undefined) {
      const id = data.favorite
      publish({ ...preferences, favorites: preferences.favorites.includes(id)
        ? preferences.favorites.filter(item => item !== id) : [...preferences.favorites, id] })
    } else if (data.add !== undefined) {
      publish({ ...preferences, indicators: [...preferences.indicators, createIndicatorInstance(data.add as IndicatorKind)] })
    } else if (data.settings !== undefined) { open('settings', data.settings as IndicatorKind); return }
    else if (data.select !== undefined) { selected = data.select as 'chart' | IndicatorKind; error = ''; render(); return }
    else if (data.hide !== undefined) {
      publish({ ...preferences,
        indicators: preferences.indicators.map(item => item.kind === data.hide ? { ...item, visible: !item.visible } : item) })
    } else if (data.remove !== undefined) {
      publish({ ...preferences, indicators: preferences.indicators.filter(item => item.kind !== data.remove) })
    }
    else if (data.up !== undefined || data.down !== undefined) {
      const panes = preferences.indicators.filter(item => paneKinds.has(item.kind))
      const index = panes.findIndex(item => item.kind === (data.up ?? data.down))
      const current = panes.find((_item, position) => position === index) as IndicatorInstance
      const adjacent = panes.find((_item, position) => position === index + (data.up === undefined ? 1 : -1)) as IndicatorInstance
      publish({ ...preferences, indicators: preferences.indicators.map(item => item.kind === current.kind
        ? adjacent : item.kind === adjacent.kind ? current : item) })
    }
    render()
  }
  function handleInput(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return
    if (target.hasAttribute('data-search')) {
      search = target.value
      element('.indicator-catalog-list').innerHTML = catalogRows()
      return
    }
    const data = target.dataset
    if (data.chart !== undefined) {
      const value = target instanceof HTMLInputElement && target.type === 'checkbox' ? target.checked : target.value
      draft = { ...draft, chart: { ...draft.chart, [data.chart]: value } }
      return
    }
    if (data.parameter !== undefined || data.color !== undefined || target.hasAttribute('data-line-width')) {
      const instance = draft.indicators.find(item => item.kind === selected) as IndicatorInstance
      if (data.parameter !== undefined) replaceDraft({ ...instance, parameters: { ...instance.parameters,
        [data.parameter]: data.parameter === 'peerSymbol' || (target instanceof HTMLSelectElement && data.parameter !== 'minutes')
          ? target.value : Number(target.value) } } as IndicatorInstance)
      else if (data.color !== undefined) {
        replaceDraft({ ...instance, colors: instance.colors.map((color, index) => index === Number(data.color) ? target.value : color) })
      }
      else replaceDraft({ ...instance, lineWidth: Number(target.value) as IndicatorInstance['lineWidth'] })
    }
  }
  container.addEventListener('click', handleClick, { signal: events.signal })
  container.addEventListener('input', handleInput, { signal: events.signal })
  container.addEventListener('change', handleInput, { signal: events.signal })
  container.ownerDocument.addEventListener('keydown', (event) => {
    if (dialog === null) return
    if (event.key === 'Escape') { close(); return }
    if (event.key !== 'Tab') return
    const panel = element('[role="dialog"]')
    const focusable = panel.querySelectorAll<HTMLElement>('button:not([disabled]), input, select')
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = container.ownerDocument.activeElement
    if (!panel.contains(active) || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault()
      focusable.forEach((candidate, index) => {
        if (index === (event.shiftKey ? focusable.length - 1 : 0)) candidate.focus()
      })
    }
  }, { signal: events.signal })
  render()
  return {
    setResults(next) { if (!disposed) { results = next; renderValues() } },
    setCrosshair(time, knownAt) { if (!disposed) { crosshair = time; decisionTime = knownAt ?? time; renderValues() } },
    dispose() { disposed = true; events.abort(); container.replaceChildren(); container.classList.remove('indicator-controls') },
  }
}
