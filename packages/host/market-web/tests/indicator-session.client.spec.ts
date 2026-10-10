// @vitest-environment jsdom
/** 指标会话通过真实公式、采集、控件和偏好模块验证详情页集成。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketCandle, MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { mountIndicatorSession } from '../src/web/indicator-session.ts'
import { IndicatorDataController } from '../src/web/indicator-data.ts'
import { createIndicatorInstance } from '../src/web/indicator-catalog.ts'
import { defaultIndicatorPreferences } from '../src/web/indicator-preferences.ts'
import type { IndicatorPreferences, IndicatorResult } from '../src/indicators/types.ts'

const config = { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80 }
const query = { product: 'usdm', symbol: 'BTCUSDT', interval: '1m' } as const
const key = 'dsh-market-indicators-v1'
const minute = 60_000
let container: HTMLDivElement
let session: ReturnType<typeof mountIndicatorSession> | undefined
let publish: ReturnType<typeof vi.fn<(results: readonly IndicatorResult[], preferences: IndicatorPreferences) => void>>
function candle(index: number): MarketCandle {
  return { openTime: index * minute, closeTime: (index + 1) * minute - 1, open: index + 1, high: index + 3, low: index, close: index + 1,
    volume: { value: index + 10, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null, baseVolume: null }
}
function market(start = 0, count = 40): MarketCandles {
  return { ...query, contract: { id: 'usdm:BTCUSDT' as MarketCandles['contract']['id'], product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: [], ticker: null },
  source: { product: 'usdm', name: '币安', status: 'ready', lastSuccessfulAt: 1, error: null }, updatedAt: 1,
  candles: Array.from({ length: count }, (_, index) => candle(start + index)) }
}
function mount(): ReturnType<typeof mountIndicatorSession> {
  publish = vi.fn()
  session = mountIndicatorSession(container, query, config, publish, document)
  return session
}
function last(): { results: readonly IndicatorResult[]; preferences: IndicatorPreferences } {
  const [results, preferences] = publish.mock.calls.at(-1)!
  return { results, preferences }
}
function click(selector: string): void { container.querySelector<HTMLButtonElement>(selector)!.click() }
function openCatalog(category: 'added' | 'all'): void {
  if (container.querySelector('.indicator-catalog') === null) click('[data-action="catalog"]')
  click(`[data-category="${category}"]`)
}
function change(selector: string, value: string): void {
  const input = container.querySelector<HTMLInputElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
function setBollPeriod(period: number): void {
  openCatalog('added')
  click('[data-settings="boll"]')
  change('[data-parameter="period"]', String(period))
  click('[data-action="save"]')
}
beforeEach(() => {
  localStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('fetch', vi.fn<typeof fetch>())
})
afterEach(() => {
  session?.dispose()
  session = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('详情指标会话', () => {
  it('历史十字线按基础柱收盘时刻显示已确认买卖，而不是按开盘时刻误藏信号', () => {
    const ut = createIndicatorInstance('ut-bot')
    localStorage.setItem(key, JSON.stringify({ ...defaultIndicatorPreferences(), indicators: [
      { ...ut, parameters: { period: 2, multiplier: 1 } },
    ] }))
    const current = mount()
    const input = market(0, 4)
    const bars = [10, 12, 15, 10].map((close, index) => ({ ...candle(index), open: close, close, high: close + 1, low: close - 1 }))
    current.update({ ...input, candles: bars }, false)
    openCatalog('added')
    current.setCrosshair(3 * minute)
    expect(container.querySelector('[data-values="ut-bot"]')?.textContent).toContain('卖出 11 · 已确认')
    current.setCrosshair(2 * minute)
    expect(container.querySelector('[data-values="ut-bot"]')?.textContent).not.toContain('卖出')
    current.setCrosshair(999 * minute)
    expect(container.querySelector('[data-values="ut-bot"]')?.textContent).not.toContain('卖出')
    current.setCrosshair(null)
    expect(container.querySelector('[data-values="ut-bot"]')?.textContent).toContain('卖出 11 · 已确认')
  })

  it('默认四项从真实引擎计算，挂载前不采集，十字线定位真实柱', () => {
    const current = mount()
    expect(fetch).not.toHaveBeenCalled()
    expect(last().results).toEqual([])
    expect(last().preferences.indicators.map(item => item.kind)).toEqual(['volume', 'boll', 'macd', 'kdj'])
    expect(container.querySelectorAll('.indicator-toolbar > button')).toHaveLength(2)
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(0)
    current.update(market(), true)
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(0)
    expect(last().results.map(item => item.kind)).toEqual(['volume', 'boll', 'macd', 'kdj'])
    const middle = last().results.find(item => item.kind === 'boll')!.series.find(item => item.key === 'middle')!
    expect(middle.points.at(-1)?.value).toBe(30.5)
    openCatalog('added')
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(4)
    expect(container.querySelector('[data-values="volume"]')?.textContent).toContain('49 BTC')
    current.setCrosshair(0)
    expect(container.querySelector('[data-values="volume"]')?.textContent).toContain('10 BTC')
    current.setCrosshair(null)
    expect(container.querySelector('[data-values="volume"]')?.textContent).toContain('49 BTC')
  })

  it('只在真实市场更新或尚未处理的reset更新辅助采集，同引用旧reset保持幂等', () => {
    const update = vi.spyOn(IndicatorDataController.prototype, 'update')
    const current = mount()
    const first = market()
    current.update(first, false)
    current.update(first, false)
    current.update(first, true)
    current.update(first, true)
    current.update(first, false)
    expect(update).toHaveBeenCalledTimes(2)
    const next = market(0, 41)
    current.update(next, false)
    expect(update).toHaveBeenCalledTimes(3)
    expect(last().results[0]!.series[0]!.points.at(-1)?.value).toBe(50)
  })

  it('参数、隐藏和添加触发重算，新增行在真实控件完成渲染后更新', async () => {
    const update = vi.spyOn(IndicatorDataController.prototype, 'update')
    const current = mount()
    current.update(market(), false)
    setBollPeriod(5)
    await Promise.resolve()
    expect(last().results.find(item => item.kind === 'boll')!.series.find(item => item.key === 'middle')!.points.at(-1)?.value).toBe(38)
    openCatalog('added')
    click('[data-hide="volume"]')
    await Promise.resolve()
    expect(last().preferences.indicators.find(item => item.kind === 'volume')?.visible).toBe(false)
    openCatalog('all')
    click('[data-add="ma"]')
    await Promise.resolve()
    expect(last().results.map(item => item.kind)).toContain('ma')
    openCatalog('added')
    expect(container.querySelector('[data-values="ma"]')?.textContent).toContain('38')
    expect(update).toHaveBeenCalledTimes(4)
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(last().preferences)
  })

  it('颜色、线宽、主图样式、顺序与收藏只重画同一缓存结果', () => {
    const update = vi.spyOn(IndicatorDataController.prototype, 'update')
    const current = mount()
    current.update(market(), false)
    const cached = last().results
    openCatalog('added')
    click('[data-settings="boll"]')
    change('[data-color="0"]', '#123456')
    change('[data-line-width]', '3')
    click('[data-action="save"]')
    expect(last().preferences.indicators.find(item => item.kind === 'boll')?.colors[0]).toBe('#123456')
    expect(last().results).toBe(cached)
    click('[data-action="settings"]')
    change('[data-chart="background"]', '#112233')
    click('[data-action="save"]')
    expect(last().preferences.chart.background).toBe('#112233')
    expect(last().results).toBe(cached)
    openCatalog('added')
    click('[data-down="volume"]')
    expect(last().preferences.indicators.map(item => item.kind)).toEqual(['macd', 'boll', 'volume', 'kdj'])
    expect(last().results).toBe(cached)
    openCatalog('all')
    click('[data-favorite="ema"]')
    expect(last().preferences.favorites).toEqual(['ema'])
    expect(last().results).toBe(cached)
    expect(update).toHaveBeenCalledOnce()
  })

  it('市场到达前可保存参数和收藏，第一次update使用最新偏好', () => {
    const update = vi.spyOn(IndicatorDataController.prototype, 'update')
    const current = mount()
    setBollPeriod(5)
    expect(update).not.toHaveBeenCalled()
    expect(last().preferences.indicators.find(item => item.kind === 'boll')?.parameters).toEqual({ period: 5, multiplier: 2 })
    openCatalog('all')
    click('[data-favorite="ma"]')
    expect(last().preferences.favorites).toEqual(['ma'])
    current.update(market(), true)
    expect(last().results.find(item => item.kind === 'boll')!.series.find(item => item.key === 'middle')!.points.at(-1)?.value).toBe(38)
  })

  it('快速连续参数保存只计算最新设置，市场update废弃此前排队的参数任务', async () => {
    const update = vi.spyOn(IndicatorDataController.prototype, 'update')
    const current = mount()
    current.update(market(), false)
    setBollPeriod(5)
    setBollPeriod(10)
    await Promise.resolve()
    expect(update).toHaveBeenCalledTimes(2)
    setBollPeriod(3)
    current.update(market(0, 41), false)
    await Promise.resolve()
    expect(update).toHaveBeenCalledTimes(3)
    expect(last().results.find(item => item.kind === 'boll')!.series.find(item => item.key === 'middle')!.points.at(-1)?.value).toBe(40)
  })

  it('localStorage getter失败回退默认值，保存失败可见且当前设置继续生效', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('权限拒绝') })
    const current = mount()
    expect(container.textContent).toContain('浏览器存储不可用')
    setBollPeriod(5)
    expect(container.textContent).toContain('当前设置已生效')
    current.update(market(), false)
    expect(last().preferences.indicators.find(item => item.kind === 'boll')?.parameters).toEqual({ period: 5, multiplier: 2 })
  })

  it('已有合法本地偏好被真实读取，setItem失败不会撤销变化', () => {
    const current = mount()
    const stored = last().preferences
    current.dispose()
    localStorage.setItem(key, JSON.stringify({ ...stored, indicators: [stored.indicators[0]] }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('额度已满') })
    mount()
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(0)
    openCatalog('added')
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(1)
    click('[data-hide="volume"]')
    expect(last().preferences.indicators[0]?.visible).toBe(false)
    expect(container.textContent).toContain('当前设置已生效')
  })

  it('真实辅助请求迟到和排队参数任务在dispose后静默，后续update和十字线不恢复控件', async () => {
    let finish: (value: Response) => void = () => { throw new Error('请求尚未建立') }
    let signal: AbortSignal | null = null
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((resolve) => {
      finish = resolve
      signal = init!.signal!
    }))
    vi.stubGlobal('fetch', fetcher)
    const current = mount()
    current.update(market(10), true)
    expect(fetcher).toHaveBeenCalledOnce()
    setBollPeriod(5)
    const count = publish.mock.calls.length
    current.dispose()
    current.dispose()
    expect(signal!.aborted).toBe(true)
    finish(new Response(JSON.stringify({ ...market(), candles: [] })))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    current.update(market(), false)
    current.setCrosshair(0)
    expect(publish).toHaveBeenCalledTimes(count)
    expect(container.children).toHaveLength(0)
  })

  it('没有浏览器窗口的离线文档明确拒绝挂载', () => {
    const offline = document.implementation.createHTMLDocument()
    expect(() => mountIndicatorSession(offline.body, query, config, vi.fn(), offline)).toThrow('缺少浏览器窗口')
  })

  it('隐藏期间推进OBV递推，滚动离开原锚点后重新显示仍保持锚点和值', async () => {
    localStorage.setItem(key, JSON.stringify({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('obv')] }))
    publish = vi.fn()
    session = mountIndicatorSession(container, query, { maxCandles: 1000, warmupCandles: 200, maxRegions: 80 }, publish, document)
    session.update(market(0, 1000), false)
    openCatalog('added')
    click('[data-hide="obv"]')
    await Promise.resolve()
    session.update(market(1000, 1000), false)
    openCatalog('added')
    click('[data-hide="obv"]')
    await Promise.resolve()
    const result = last().results.find(item => item.kind === 'obv')!
    expect(result.anchorTime).toBe(0)
    expect(result.series[0]!.points.at(-1)?.value).toBe(2_018_990)
  })

  it('离开十字线恢复真实最新柱，缺失VWAP锚点时不把前一日的最后值冒充最新', () => {
    localStorage.setItem(key, JSON.stringify({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('vwap')] }))
    const current = mount()
    const input = market()
    const bars = [0, 1, 1441].map(index => ({ ...candle(index),
      quoteVolume: { value: (index + 1) * (index + 10), unit: 'USDT', kind: 'quote-asset' as const } }))
    current.update({ ...input, candles: bars }, false)
    const points = last().results[0]!.series[0]!.points
    expect(points.map(point => point.openTime)).toEqual([0, minute])
    openCatalog('added')
    const values = () => container.querySelector('[data-values="vwap"]')!.textContent
    expect(values()).toContain('VWAP —')
    current.setCrosshair(0)
    expect(values()).toContain('VWAP 1 USDT')
    current.setCrosshair(null)
    expect(values()).toContain('VWAP —')
  })

  it('未收到市场或窗口为空时十字线恢复操作保持等待状态', () => {
    const current = mount()
    current.setCrosshair(0)
    current.setCrosshair(null)
    current.update(market(0, 0), false)
    current.setCrosshair(null)
    openCatalog('added')
    expect(container.querySelectorAll('[data-indicator-row]')).toHaveLength(4)
    expect(last().results.every(result => result.series.every(series => series.points.length === 0))).toBe(true)
  })
})
