// @vitest-environment jsdom
/** 详情使用真实数据控制器；仅替换 HTTP 和外部图表。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketCandle, MarketCandles, MarketContractId } from '@deepseek-ai/dsh-host-market-binance'
import { mountContractDetail } from '../src/web/detail.ts'
import type { DetailRoute } from '../src/web/detail.ts'
import type { IndicatorPreferences, IndicatorResult } from '../src/indicators/types.ts'
import { defaultIndicatorPreferences } from '../src/web/indicator-preferences.ts'

const chart = vi.hoisted(() => ({ setCandles: vi.fn(), setIndicators: vi.fn(), scrollToLatest: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
  callbacks: { onHistory: () => {}, onCrosshair: (_candle: MarketCandle | null) => {} }, mounts: vi.fn() }))
vi.mock('../src/web/candle-chart.ts', () => ({ mountCandleChart: (container: HTMLElement, units: object, callbacks: typeof chart.callbacks) => {
  chart.mounts(container, units)
  chart.callbacks = callbacks
  return chart
} }))
const indicators = vi.hoisted(() => ({ update: vi.fn(), setCrosshair: vi.fn(), dispose: vi.fn(), mount: vi.fn(),
  publish: (_results: readonly IndicatorResult[], _preferences: IndicatorPreferences) => {} }))
vi.mock('../src/web/indicator-session.ts', () => ({ mountIndicatorSession: (...args: unknown[]) => {
  indicators.mount(...args)
  indicators.publish = args[3] as typeof indicators.publish
  return indicators
} }))
const config = { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 }
const route: DetailRoute = { product: 'usdm', symbol: 'BTCUSDT', interval: '5m', returnTo: '#/gainers?search=BTC&page=2&pageSize=20' }
const bar = (openTime: number, close = 110): MarketCandle => ({
  openTime, closeTime: openTime + 299_999, open: 100, high: 120, low: 90, close,
  volume: { value: 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 1100, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
  takerBuyVolume: null, takerBuyQuoteVolume: null,
})
const fixture: MarketCandles = { product: 'usdm', symbol: 'BTCUSDT', interval: '5m', updatedAt: 1_700_000_000_000,
  contract: { id: 'usdm:BTCUSDT' as MarketContractId, product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [],
    ticker: { lastPrice: 111, priceChangePercent: 2.5, highPrice: 130, lowPrice: 80,
      volume: { value: 200, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 22_000, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null, closeTime: 1_700_000_000_000 } },
  source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1_700_000_000_000, error: null },
  candles: [bar(600_000), bar(900_000, 115)],
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
let dispose: (() => void) | undefined
let root: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('2023/11/15 06:13:20')
  Object.defineProperty(document, 'fullscreenElement', { get: () => null, configurable: true })
  history.replaceState(null, '', location.pathname)
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function flush() { await vi.advanceTimersByTimeAsync(0) }
const button = (id: string) => root.querySelector<HTMLButtonElement>(id)!

describe('基础合约K线详情', () => {
  it('显示真实报价、OHLC和成交量，周期链接保留返回列表位置', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => json(fixture)))
    dispose = mountContractDetail(root, route, 5000, config)
    expect(root.querySelector('#detail-status')?.textContent).toContain('正在读取K线')
    await flush()
    expect(root.querySelector('.contract-detail')).not.toBeNull()
    expect(root.querySelector<HTMLAnchorElement>('.detail-back')?.getAttribute('href')).toBe(route.returnTo)
    expect(root.querySelector('[data-interval="5m"]')?.getAttribute('aria-current')).toBe('true')
    const link = root.querySelector<HTMLAnchorElement>('[data-interval="1m"]')!
    expect(link.hash).toBe('#/contract/usdm/BTCUSDT?interval=1m&return=' + encodeURIComponent(route.returnTo))
    expect(root.querySelector('#detail-price')?.textContent).toContain('115')
    expect(root.querySelector('#detail-change')?.textContent).toBe('+2.50%')
    expect(root.querySelector('#detail-amount')?.textContent).toContain('22,000 USDT')
    expect(root.querySelector('#detail-legend')?.textContent).toContain('收 115')
    expect(root.querySelector('#detail-legend')?.textContent).toContain('成交量 10 BTC')
    expect(chart.mounts).toHaveBeenCalledWith(root.querySelector('#detail-chart'), { quoteAsset: 'USDT', volumeUnit: 'BTC', volumeKind: 'base-asset' })
    expect(chart.setCandles).toHaveBeenCalledWith(fixture.candles, 'initial')
    expect(indicators.mount).toHaveBeenCalledWith(root.querySelector('#detail-indicators'), route, config, expect.any(Function), document)
    expect(root.querySelector('.detail-tools .detail-periods')).not.toBeNull()
    expect(root.querySelector('.detail-tools #detail-indicators')).not.toBeNull()
    expect(root.querySelector('.detail-tools #detail-fullscreen')).not.toBeNull()
    expect(root.querySelector('.detail-chart-panel #detail-indicators')).toBeNull()
    expect(indicators.update).toHaveBeenCalledWith(fixture, false)
    indicators.publish([], defaultIndicatorPreferences())
    expect(chart.setIndicators).toHaveBeenCalledWith([], defaultIndicatorPreferences())
    expect(root.querySelector('#detail-retry')?.hasAttribute('hidden')).toBe(true)
    expect(root.textContent).not.toMatch(/RSI|MACD|买入|卖出|订单流/)
    expect(root.querySelector<HTMLAnchorElement>('.chart-attribution')?.href).toBe('https://www.tradingview.com/')
    expect(root.textContent).toMatchSnapshot()
  })

  it('十字光标展示对应K线，离开时恢复最新；历史加载与回到最新可操作', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture))
      .mockResolvedValueOnce(json({ ...fixture, candles: [bar(300_000)] }))
      .mockResolvedValueOnce(json({ ...fixture, candles: [] }))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    chart.callbacks.onCrosshair(fixture.candles[0]!)
    expect(indicators.setCrosshair).toHaveBeenLastCalledWith(600_000)
    expect(root.querySelector('#detail-legend')?.textContent).toContain('收 110')
    chart.callbacks.onHistory()
    await flush()
    expect(root.querySelector('#detail-legend')?.textContent).toContain('收 110')
    chart.callbacks.onCrosshair(null)
    expect(indicators.setCrosshair).toHaveBeenLastCalledWith(null)
    expect(root.querySelector('#detail-legend')?.textContent).toContain('收 115')
    expect(chart.setCandles).toHaveBeenLastCalledWith([bar(300_000), ...fixture.candles], 'history')
    button('#detail-latest').click()
    expect(chart.scrollToLatest).toHaveBeenCalledTimes(1)
    button('#detail-history').click()
    await flush()
    expect(button('#detail-history').disabled).toBe(true)
    expect(button('#detail-history').textContent).toBe('已加载全部可用历史')
  })

  it('HTTP失败可重试，保留已有图表；空K线与未知合约分别显示中文状态', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({}, 404)).mockResolvedValueOnce(json(fixture))
      .mockRejectedValueOnce(new Error('连接失败。'))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    expect(root.querySelector('#detail-status')?.textContent).toContain('合约不存在或当前不可用')
    expect(chart.mounts).not.toHaveBeenCalled()
    button('#detail-retry').click()
    await flush()
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('#detail-status')?.textContent).toContain('已保留上次K线')
    expect(chart.dispose).not.toHaveBeenCalled()
    expect(root.querySelector('#detail-price')?.textContent).toContain('115')
    dispose()
    fetcher.mockResolvedValueOnce(json({ ...fixture, candles: [] }))
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    expect(root.querySelector('#detail-status')?.textContent).toContain('暂无可用K线')
    expect(button('#detail-history').disabled).toBe(true)
  })

  it('更多周期区分1分和自然月，并在后台暂停和卸载时停止请求与事件', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    const select = root.querySelector<HTMLSelectElement>('#detail-more-periods')!
    select.value = '1M'
    select.dispatchEvent(new Event('change'))
    expect(location.hash).toContain('interval=1M')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(root.querySelector('#detail-status')?.textContent).toContain('暂停')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('pagehide'))
    expect(root.querySelector('#detail-status')?.textContent).toContain('暂停')
    window.dispatchEvent(new Event('pageshow'))
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event('resize'))
    expect(chart.resize).toHaveBeenCalled()
    dispose()
    chart.resize.mockClear()
    window.dispatchEvent(new Event('resize'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(chart.dispose).toHaveBeenCalledTimes(1)
    expect(indicators.dispose).toHaveBeenCalledTimes(1)
    expect(chart.resize).not.toHaveBeenCalled()
  })

  it('全屏按钮调用浏览器实际API，成功后更新状态；拒绝后恢复可重试按钮', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => json(fixture)))
    let full: Element | null = null
    vi.spyOn(document, 'fullscreenElement', 'get').mockImplementation(() => full)
    const exit = vi.fn<() => Promise<void>>().mockImplementation(async () => { full = null; document.dispatchEvent(new Event('fullscreenchange')) })
    Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true })
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    const panel = root.querySelector<HTMLElement>('.contract-detail')!
    const request = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('浏览器拒绝。'))
      .mockImplementation(async () => { full = panel; document.dispatchEvent(new Event('fullscreenchange')) })
    Object.defineProperty(panel, 'requestFullscreen', { value: request, configurable: true })
    button('#detail-fullscreen').click()
    await flush()
    expect(button('#detail-fullscreen').disabled).toBe(false)
    expect(root.querySelector('#detail-status')?.textContent).toContain('无法切换全屏')
    button('#detail-fullscreen').click()
    await flush()
    expect(request).toHaveBeenCalledTimes(2)
    expect(button('#detail-fullscreen').textContent).toBe('退出全屏')
    const fullscreenExit = document.fullscreenElement?.querySelector<HTMLButtonElement>('#detail-fullscreen')
    expect(fullscreenExit).toBe(button('#detail-fullscreen'))
    expect(document.fullscreenElement?.querySelector('.detail-toolbar #detail-indicators')).toBe(root.querySelector('#detail-indicators'))
    expect(root.querySelectorAll('#detail-fullscreen')).toHaveLength(1)
    expect(chart.resize).toHaveBeenCalled()
    fullscreenExit!.click()
    await flush()
    expect(exit).toHaveBeenCalledTimes(1)
    expect(button('#detail-fullscreen').textContent).toBe('全屏')
  })

  it('历史失败按钮重试同一段，长时间离线后明确显示重载并报告来源过期', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture)).mockRejectedValueOnce(new Error('历史失败。'))
      .mockResolvedValueOnce(json({ ...fixture, candles: [bar(300_000)] }))
      .mockResolvedValueOnce(json({ ...fixture, candles: [bar(100_000_000)], source: { ...fixture.source, status: 'stale', error: '数据过期。' } }))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    button('#detail-history').click()
    await flush()
    expect(root.querySelector('#detail-status')?.textContent).toContain('历史失败')
    button('#detail-retry').click()
    await flush()
    expect(fetcher.mock.calls[2]?.[0]).toContain('endTime=599999')
    await vi.advanceTimersByTimeAsync(5000)
    expect(root.querySelector('#detail-status')?.textContent).toContain('已重新载入最新500根')
    expect(root.querySelector('#detail-status')?.textContent).toContain('数据过期')
    expect(chart.setCandles).toHaveBeenLastCalledWith([bar(100_000_000)], 'initial')
  })

  it.each([-2, 0, null])('保留24h负涨跌、零值或缺失状态：%s', async (change) => {
    const data: MarketCandles = { ...fixture, contract: { ...fixture.contract,
      ticker: { ...fixture.contract.ticker!, priceChangePercent: change, quoteVolume: null } } }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => json(data)))
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    expect(root.querySelector('#detail-change')?.textContent).toBe(change === null ? '—' : change.toFixed(2) + '%')
    expect(root.querySelector('#detail-change')?.className).toBe(change === null || change === 0 ? 'muted' : 'negative')
    expect(root.querySelector('#detail-amount')?.textContent).toBe('200 BTC')
    expect(root.querySelector('#detail-amount-secondary')?.textContent).toBe('—')
  })

  it('达到保留上限显示资源限制，不把上限当成已取完全部历史', async () => {
    const data = { ...fixture, candles: Array.from({ length: 1000 }, (_, index) => bar((index + 1) * 300_000)) }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ ...data, candles: data.candles.slice(500) }))
      .mockResolvedValueOnce(json({ ...data, candles: data.candles.slice(0, 500) }))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, { ...config, maxCandles: 1000 })
    await flush()
    button('#detail-history').click()
    await flush()
    expect(button('#detail-history').disabled).toBe(true)
    expect(button('#detail-history').textContent).toBe('已达K线保留上限')
    chart.callbacks.onHistory()
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('只有真正换窗重载才重置指标，持久重载提示与重复可见事件不重复清空计算', async () => {
    const firstReload = { ...fixture, candles: [bar(100_000_000)] }
    const continuation = { ...fixture, candles: [bar(100_000_000, 112), bar(100_300_000)] }
    const secondReload = { ...fixture, candles: [bar(200_000_000)] }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture))
      .mockResolvedValueOnce(json(firstReload)).mockResolvedValueOnce(json(continuation))
      .mockResolvedValueOnce(json(secondReload))
    vi.stubGlobal('fetch', fetcher)
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    await vi.advanceTimersByTimeAsync(5000)
    expect(indicators.update).toHaveBeenLastCalledWith(firstReload, true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(indicators.update).toHaveBeenLastCalledWith(continuation, false)
    expect(root.querySelector('#detail-status')?.textContent).toContain('已重新载入最新500根')
    const calls = indicators.update.mock.calls.length
    window.dispatchEvent(new Event('pagehide'))
    expect(indicators.update).toHaveBeenCalledTimes(calls)
    window.dispatchEvent(new Event('pageshow'))
    await flush()
    expect(indicators.update).toHaveBeenLastCalledWith(secondReload, true)
    expect(indicators.update.mock.calls.filter(call => call[1] === true)).toHaveLength(2)
  })

  it('COIN-M以张为原始成交量，币本位成交量独立显示；月线保持选择', async () => {
    const coin: MarketCandles = { ...fixture, product: 'coinm', symbol: 'BTCUSD_PERP', interval: '1M',
      contract: { ...fixture.contract, id: 'coinm:BTCUSD_PERP' as MarketContractId, product: 'coinm', symbol: 'BTCUSD_PERP',
        quoteAsset: 'USD', marginAsset: 'BTC', ticker: { ...fixture.contract.ticker!, quoteVolume: null,
          volume: { value: 10_000, unit: 'contract', kind: 'contracts' }, baseVolume: { value: 12, unit: 'BTC', kind: 'base-asset' } } },
      source: { ...fixture.source, product: 'coinm' }, candles: [{ ...bar(600_000),
        volume: { value: 100, unit: 'contract', kind: 'contracts' }, quoteVolume: null, baseVolume: { value: 1.2, unit: 'BTC', kind: 'base-asset' } }] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => json(coin)))
    dispose = mountContractDetail(root, { ...route, product: 'coinm', symbol: 'BTCUSD_PERP', interval: '1M' }, 5000, config)
    await flush()
    expect(root.querySelector<HTMLSelectElement>('#detail-more-periods')?.value).toBe('1M')
    expect(root.querySelector('#detail-legend')?.textContent).toContain('成交量 100 张')
    expect(root.querySelector('#detail-amount')?.textContent).toBe('10,000 张')
    expect(root.querySelector('#detail-amount-secondary')?.textContent).toBe('12 BTC')
    expect(chart.mounts).toHaveBeenCalledWith(root.querySelector('#detail-chart'), { quoteAsset: 'USD', volumeUnit: 'contract', volumeKind: 'contracts' })
    const more = root.querySelector<HTMLSelectElement>('#detail-more-periods')!
    more.value = ''
    more.dispatchEvent(new Event('change'))
    expect(location.hash).toBe('')
  })

  it('没有24h报价和K线时展示缺失值，后台首次挂载不请求，卸载早于响应也安全', async () => {
    const data = { ...fixture, candles: [], contract: { ...fixture.contract, ticker: null } }
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(data))
    vi.stubGlobal('fetch', fetcher)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    dispose = mountContractDetail(root, route, 5000, config)
    expect(fetcher).not.toHaveBeenCalled()
    expect(root.querySelector('#detail-status')?.textContent).toContain('暂停')
    window.dispatchEvent(new Event('resize'))
    document.dispatchEvent(new Event('fullscreenchange'))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(root.querySelector('#detail-price')?.textContent).toBe('—')
    expect(root.querySelector('#detail-change')?.textContent).toBe('—')
    expect(root.querySelector('#detail-amount')?.textContent).toBe('—')
    expect(root.querySelector('#detail-amount-secondary')?.textContent).toBe('—')
    expect(root.querySelector('#detail-legend')?.textContent).toContain('成交量 —')
    dispose()
    dispose()
    expect(chart.dispose).not.toHaveBeenCalled()
    const detached = document.implementation.createHTMLDocument().createElement('div')
    expect(() => mountContractDetail(detached, route, 5000, config)).toThrow('缺少浏览器窗口')
  })

  it('切换全屏尚未结算时卸载，迟到拒绝不会修改已卸载页面', async () => {
    let reject: ((reason: Error) => void) | undefined
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => json(fixture)))
    dispose = mountContractDetail(root, route, 5000, config)
    await flush()
    const panel = root.querySelector<HTMLElement>('.contract-detail')!
    const request = vi.fn<() => Promise<void>>().mockImplementation(() => new Promise((_resolve, failed) => { reject = failed }))
    Object.defineProperty(panel, 'requestFullscreen', { value: request, configurable: true })
    button('#detail-fullscreen').click()
    button('#detail-fullscreen').click()
    expect(request).toHaveBeenCalledTimes(1)
    dispose()
    const before = root.textContent
    reject?.(new Error('已切换页面。'))
    await flush()
    expect(root.textContent).toBe(before)
  })
})
