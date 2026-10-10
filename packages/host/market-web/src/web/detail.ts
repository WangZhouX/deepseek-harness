/** 完整合约K线详情与独立的指标设置会话。 */
import type { CandleInterval, MarketCandle, MarketCandles, MarketProduct } from '@deepseek-ai/dsh-host-market-binance'
import { mountCandleChart } from './candle-chart.ts'
import { DetailDataController } from './detail-data.ts'
import type { DetailDataState } from './detail-data.ts'
import type { IndicatorRuntimeConfig } from '../indicators/types.ts'
import { mountIndicatorSession } from './indicator-session.ts'
import { text } from './locale.ts'
import { formatAmount } from './view.ts'

/** 路由已校验的完整合约和返回列表位置。 */
export interface DetailRoute {
  readonly product: MarketProduct
  readonly symbol: string
  readonly interval: CandleInterval
  readonly returnTo: string
}

const commonPeriods: readonly CandleInterval[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
const otherPeriods: readonly CandleInterval[] = ['3m', '2h', '6h', '8h', '12h', '3d', '1w', '1M']

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
function price(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 })
}
function routeUrl(route: DetailRoute, interval: CandleInterval): string {
  return `#/contract/${route.product}/${encodeURIComponent(route.symbol)}?interval=${interval}&return=${encodeURIComponent(route.returnTo)}`
}

/**
 * 挂载合约K线和指标详情。
 * @param root - 页面根节点。
 * @param route - 已校验的合约详情路由。
 * @param refreshIntervalMs - 当前窗口的刷新间隔。
 * @param config - 经过入口校验的指标资源上限。
 * @returns 取消请求、图表和事件的卸载函数。
 */
export function mountContractDetail(
  root: HTMLElement, route: DetailRoute, refreshIntervalMs: number, config: IndicatorRuntimeConfig,
): () => void {
  const document = root.ownerDocument
  const window = document.defaultView
  if (window === null) throw new Error(text.detail.missingWindow)
  root.innerHTML = `<main class="contract-detail">
    <header class="detail-toolbar"><a class="detail-back" href="${escapeHtml(route.returnTo)}">← ${text.detail.back}</a>
      <div class="detail-identity"><h1>${escapeHtml(route.symbol)}</h1><span>${text.products[route.product]} · ${text.detail.title}</span></div>
      <div class="detail-tools"><nav class="detail-periods" aria-label="${text.detail.period}">${commonPeriods.map(interval =>
        `<a class="detail-period" data-interval="${interval}" href="${escapeHtml(routeUrl(route, interval))}"${interval === route.interval ? ' aria-current="true"' : ''}>${text.detail.periods[interval]}</a>`).join('')}
      <label class="sr-only" for="detail-more-periods">${text.detail.morePeriods}</label><select id="detail-more-periods" aria-label="${text.detail.morePeriods}">
      <option value="">${text.detail.morePeriods}</option>${otherPeriods.map(interval => `<option value="${interval}"${interval === route.interval ? ' selected' : ''}>${text.detail.periods[interval]}</option>`).join('')}</select></nav>
      <div id="detail-indicators"></div><button id="detail-fullscreen" type="button">${text.detail.fullscreen}</button></div></header>
    <section class="detail-quote-strip" aria-label="${text.basicData}"><div class="detail-quote-main"><span>${text.price}</span><strong id="detail-price">—</strong><span id="detail-quote-unit"></span></div>
      <div><span>${text.change}</span><strong id="detail-change">—</strong></div><div><span>${text.high}</span><strong id="detail-high">—</strong></div>
      <div><span>${text.low}</span><strong id="detail-low">—</strong></div><div><span>${text.amount}</span><strong id="detail-amount">—</strong><span id="detail-amount-secondary"></span></div></section>
    <section class="detail-chart-panel" aria-label="${text.detail.chart}"><div class="detail-chart-heading"><strong>${escapeHtml(route.symbol)} · ${text.detail.periods[route.interval]}</strong><span>${text.detail.source}</span></div>
      <div class="detail-chart-legend" id="detail-legend" aria-live="off">${text.detail.open} — · ${text.detail.high} — · ${text.detail.low} — · ${text.detail.close} — · ${text.detail.volume} —</div>
      <div id="detail-chart" role="img" aria-label="${text.detail.chart}"></div></section>
    <div class="detail-status-line"><p class="detail-status" id="detail-status" role="status">${text.detail.loading}</p><button id="detail-retry" type="button" hidden>${text.retry}</button></div>
    <footer class="detail-footer"><div class="detail-actions"><button id="detail-history" type="button" disabled>${text.detail.loadHistory}</button>
      <button id="detail-latest" type="button" disabled>${text.detail.latest}</button></div>
      <a class="chart-attribution" href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">${text.detail.attribution}</a></footer></main>`

  function element(selector: string): HTMLElement {
    // 固定选择器仅引用本函数生成的节点。
    return root.querySelector<HTMLElement>(selector) as HTMLElement
  }
  const historyButton = element('#detail-history') as HTMLButtonElement
  const latestButton = element('#detail-latest') as HTMLButtonElement
  const retryButton = element('#detail-retry') as HTMLButtonElement
  const fullButton = element('#detail-fullscreen') as HTMLButtonElement
  const morePeriods = element('#detail-more-periods') as HTMLSelectElement
  const panel = element('.contract-detail')
  const events = new AbortController()
  let chart: ReturnType<typeof mountCandleChart> | undefined
  let displayed: MarketCandles | null = null
  let state: DetailDataState
  let hovered: number | null = null
  let paused = document.visibilityState === 'hidden'
  let fullscreenError = ''
  const indicators = mountIndicatorSession(element('#detail-indicators'), route, config,
    (results, preferences) => { chart?.setIndicators(results, preferences) }, document)

  function legend(candle: MarketCandle | undefined): void {
    element('#detail-legend').textContent = `${text.detail.open} ${price(candle?.open)} · ${text.detail.high} ${price(candle?.high)} · ${text.detail.low} ${price(candle?.low)} · ${text.detail.close} ${price(candle?.close)} · ${text.detail.volume} ${formatAmount(candle?.volume ?? null)}`
  }

  function status(): void {
    const error = state.error ?? state.historyError
    const messages: string[] = []
    if (fullscreenError !== '') messages.push(fullscreenError)
    if (error !== null) messages.push(error, ...(state.data === null ? [] : [text.detail.retained]))
    if (paused) messages.push(text.detail.paused)
    else if (state.loading && state.data === null) messages.push(text.detail.loading)
    else if (state.historyLoading) messages.push(text.detail.historyLoading)
    else if (state.data !== null) {
      if (state.data.candles.length === 0) messages.push(text.detail.empty)
      else {
        messages.push(`${text.detail.ready} · ${text.detail.updated} ${new Date(state.data.updatedAt).toLocaleString('zh-CN', { hour12: false })}`)
        if (state.reloaded) messages.push(text.detail.reloaded)
      }
      if (state.data.source.status !== 'ready') messages.push(text.sourceStatus[state.data.source.status])
      if (state.data.source.error !== null) messages.push(state.data.source.error)
    }
    element('#detail-status').textContent = messages.join(' · ')
    retryButton.hidden = error === null && fullscreenError === ''
    retryButton.disabled = paused || state.loading || state.historyLoading
  }

  function render(next: DetailDataState): void {
    state = next
    root.setAttribute('aria-busy', String(next.loading))
    const data = next.data
    const hasCandles = data !== null && data.candles.length > 0
    historyButton.disabled = paused || !hasCandles || next.historyLoading || next.historyExhausted || next.historyLimited
    historyButton.textContent = next.historyLoading ? text.detail.historyLoading
      : next.historyLimited ? text.detail.historyLimit
        : next.historyExhausted ? text.detail.historyEnd : text.detail.loadHistory
    latestButton.disabled = !hasCandles
    if (data !== null && data !== displayed) {
      // reloaded 是持久提示；真正重载只在新数据以 initial 模式替换已有数据时发生。
      const reset = displayed !== null && next.mode === 'initial'
      displayed = data
      const ticker = data.contract.ticker
      const change = ticker?.priceChangePercent
      element('#detail-price').textContent = price(data.candles.at(-1)?.close ?? ticker?.lastPrice)
      element('#detail-quote-unit').textContent = data.contract.quoteAsset
      element('#detail-change').textContent = change === null || change === undefined ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`
      element('#detail-change').className = change === null || change === undefined || change === 0 ? 'muted' : change > 0 ? 'positive' : 'negative'
      element('#detail-high').textContent = price(ticker?.highPrice)
      element('#detail-low').textContent = price(ticker?.lowPrice)
      element('#detail-amount').textContent = formatAmount(ticker?.quoteVolume ?? ticker?.volume ?? null)
      element('#detail-amount-secondary').textContent = formatAmount(ticker?.baseVolume ?? (ticker?.quoteVolume === null || ticker === null ? null : ticker.volume))
      const first = data.candles[0]
      if (first !== undefined) {
        chart ??= mountCandleChart(element('#detail-chart'), {
          quoteAsset: data.contract.quoteAsset, volumeUnit: first.volume.unit, volumeKind: first.volume.kind,
        }, {
          onHistory: () => { void controller.loadHistory() },
          onCrosshair: (candle) => {
            hovered = candle?.openTime ?? null
            indicators.setCrosshair(hovered)
            legend(candle ?? displayed?.candles.at(-1))
          },
        })
        chart.setCandles(data.candles, next.mode)
      }
      indicators.update(data, reset)
      legend((hovered === null ? undefined : data.candles.find(candle => candle.openTime === hovered)) ?? data.candles.at(-1))
    }
    status()
  }

  const controller = new DetailDataController(route, refreshIntervalMs, render, document, config.maxCandles)
  const signal = events.signal
  historyButton.addEventListener('click', () => { void controller.loadHistory() }, { signal })
  latestButton.addEventListener('click', () => { chart?.scrollToLatest() }, { signal })
  retryButton.addEventListener('click', () => {
    fullscreenError = ''
    if (state.historyError !== null && state.error === null) void controller.loadHistory()
    else void controller.retry()
  }, { signal })
  morePeriods.addEventListener('change', () => {
    const interval = otherPeriods.find(interval => interval === morePeriods.value)
    if (interval !== undefined) window.location.hash = routeUrl(route, interval)
  }, { signal })

  function fullscreenChanged(): void {
    fullButton.textContent = document.fullscreenElement === panel ? text.detail.exitFullscreen : text.detail.fullscreen
    chart?.resize()
  }
  async function fullscreen(): Promise<void> {
    fullButton.disabled = true
    fullscreenError = ''
    try {
      if (document.fullscreenElement === panel) await document.exitFullscreen()
      else await panel.requestFullscreen()
    } catch (_error) {
      fullscreenError = text.detail.fullscreenError
    } finally {
      if (!signal.aborted) {
        fullButton.disabled = false
        fullscreenChanged()
        status()
      }
    }
  }
  fullButton.addEventListener('click', () => { void fullscreen() }, { signal })
  document.addEventListener('fullscreenchange', fullscreenChanged, { signal })
  window.addEventListener('resize', () => { chart?.resize() }, { signal })
  document.addEventListener('visibilitychange', () => {
    paused = document.visibilityState === 'hidden'
    render(state)
  }, { signal })
  window.addEventListener('pagehide', () => { paused = true; render(state) }, { signal })
  window.addEventListener('pageshow', () => { paused = document.visibilityState === 'hidden'; render(state) }, { signal })
  controller.start()
  return () => {
    if (signal.aborted) return
    events.abort()
    controller.dispose()
    indicators.dispose()
    chart?.dispose()
  }
}
