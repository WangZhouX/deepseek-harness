// @vitest-environment jsdom
/** 指标控件通过真实DOM验证目录、草稿和当前柱显示。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IndicatorPreferences, IndicatorResult } from '../src/indicators/types.ts'
import { mountIndicatorControls } from '../src/web/indicator-panel.ts'
import { defaultIndicatorPreferences } from '../src/web/indicator-preferences.ts'
import { createIndicatorInstance, indicatorDefinitions } from '../src/web/indicator-catalog.ts'

let root: HTMLDivElement
let controls: ReturnType<typeof mountIndicatorControls>
let current: IndicatorPreferences
let persist: ReturnType<typeof vi.fn<(value: IndicatorPreferences) => boolean>>
const config = { maxCandles: 1000, warmupCandles: 200, maxRegions: 100 }
const get = (selector: string) => root.querySelector<HTMLElement>(selector)!
const getInput = (selector: string) => root.querySelector<HTMLInputElement>(selector)!
const getButton = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
const getSelect = (selector: string) => root.querySelector<HTMLSelectElement>(selector)!
const click = (selector: string) => { getButton(selector).click() }
function manage() {
  if (root.querySelector('.indicator-catalog') === null) click('[data-action="catalog"]')
  click('[data-category="added"]')
}
function openIndicatorSettings(kind: string) { manage(); click(`[data-settings="${kind}"]`) }
function change(selector: string, value: string) {
  const input = getInput(selector)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
function mount(preferences = defaultIndicatorPreferences(), storageError: string | null = null) {
  current = preferences
  persist = vi.fn((value) => { current = value; return true })
  controls = mountIndicatorControls(root, { config, preferences, storageError, onChange: persist })
}
beforeEach(() => { root = document.createElement('div'); document.body.append(root); vi.spyOn(Date, 'now').mockReturnValue(2500) })
afterEach(() => { controls?.dispose(); document.body.replaceChildren(); vi.restoreAllMocks() })

describe('指标选择与设置', () => {
  it('顶栏默认仅显示两个入口，已添加列表按需打开并使用缓存结果和搜索', () => {
    mount()
    expect(root.querySelectorAll('button')).toHaveLength(2)
    expect(root.querySelector('[data-indicator-row]')).toBeNull()
    expect(root.querySelector('.indicator-added')).toBeNull()
    expect(root.innerHTML).toMatchSnapshot()
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'macd', placement: 'pane', status: 'ready', reason: null,
      series: [{ key: 'dif', type: 'line', colorIndex: 0, points: [{ openTime: 1000, value: 4, confirmedAt: 1999 }] }],
      directions: [], regions: [], candles: [], unit: 'USDT', anchorTime: null }
    controls.setResults([result])
    controls.setCrosshair(1000)
    manage()
    expect(root.querySelectorAll('[data-indicator-row]')).toHaveLength(4)
    expect(get('[data-values="macd"]').textContent).toContain('DIF 4 USDT')
    change('[data-search]', 'macd')
    expect(root.querySelectorAll('[data-indicator-row]')).toHaveLength(1)
    controls.setResults([{ ...result, series: [{ ...result.series[0]!, points: [{ openTime: 1000, value: 6, confirmedAt: 1999 }] }] }])
    expect(get('[data-values="macd"]').textContent).toContain('DIF 6 USDT')
    controls.setCrosshair(2000)
    expect(get('[data-values="macd"]').textContent).toContain('—')
    change('[data-search]', '不存在')
    expect(root.textContent).toContain('没有符合条件的指标')
    controls.setResults([result])
    controls.setCrosshair(null)
    change('[data-search]', '')
    expect(root.querySelectorAll('[data-indicator-row]')).toHaveLength(4)
    click('[data-action="close"]')
    expect(root.querySelector('[data-indicator-row]')).toBeNull()
    controls.setResults([result])
    controls.setCrosshair(1000)
    manage()
    expect(get('[data-values="macd"]').textContent).toContain('DIF 4 USDT')
    openIndicatorSettings('macd')
    click('[data-action="cancel"]')
    expect(root.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(get('[data-action="catalog"]'))
  })

  it('保留完整目录和不可用原因，通过搜索、分类、收藏添加真实指标', () => {
    mount()
    expect(root.textContent).toContain('指标')
    expect(root.querySelectorAll('[data-indicator-row]')).toHaveLength(0)
    click('[data-action="catalog"]')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(101)
    expect(getButton('[data-add="smc"]').disabled).toBe(true)
    expect(get('[data-catalog-row="smc"]').textContent).toContain('待定义规则')
    get('[data-add="smc"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(persist).not.toHaveBeenCalled()
    change('[data-search]', '超级趋势')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(3)
    expect(get('.indicator-catalog-list').innerHTML).toMatchSnapshot()
    click('[data-favorite="supertrend"]')
    expect(current.favorites).toContain('supertrend')
    change('[data-search]', '')
    click('[data-category="favorites"]')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(1)
    click('[data-add="supertrend"]')
    expect(current.indicators.map(item => item.kind)).toContain('supertrend')
    expect(getButton('[data-add="supertrend"]').disabled).toBe(true)
    click('[data-category="classic"]')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(51)
    click('[data-category="featured"]')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(50)
    click('[data-category="all"]')
    click('[data-favorite="supertrend"]')
    expect(current.favorites).toEqual([])
    click('[data-action="close"]')
    expect(root.querySelector('[role="dialog"]')).toBeNull()
  })

  it('经典分类可添加SAR并保存小数加速参数，未定义项显示逐项原因', () => {
    mount()
    click('[data-action="catalog"]')
    click('[data-category="classic"]')
    expect(root.querySelectorAll('[data-catalog-row]')).toHaveLength(51)
    expect(getButton('[data-add="td"]').disabled).toBe(true)
    expect(get('[data-catalog-row="td"]').textContent).toContain('待定义规则')
    change('[data-search]', 'SAR')
    click('[data-add="sar"]')
    change('[data-search]', '')
    openIndicatorSettings('sar')
    expect(getInput('[data-parameter="start"]').min).toBe('0.001')
    expect(getInput('[data-parameter="step"]').step).toBe('0.001')
    expect(getInput('[data-parameter="maximum"]').max).toBe('1')
    change('[data-parameter="start"]', '0.03')
    change('[data-parameter="step"]', '0.015')
    change('[data-parameter="maximum"]', '0.25')
    click('[data-action="save"]')
    expect(current.indicators.find(item => item.kind === 'sar')?.parameters).toEqual({ start: 0.03, step: 0.015, maximum: 0.25 })
    expect(root.querySelectorAll('.indicator-toolbar button')).toHaveLength(2)
  })

  it('多周期来源与数值计算周期分别设置，QQE默认小数无需改写', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('mtf-macd'),
      createIndicatorInstance('mtf-supertrend'), createIndicatorInstance('pivots'), createIndicatorInstance('qqe')] })
    openIndicatorSettings('mtf-macd')
    expect(getSelect('[data-parameter="timeframe"]').options).toHaveLength(5)
    change('[data-parameter="timeframe"]', '4h')
    change('[data-parameter="fast"]', '8')
    click('[data-select="mtf-supertrend"]')
    expect(getSelect('[data-parameter="timeframe"]').options).toHaveLength(5)
    change('[data-parameter="timeframe"]', '1w')
    change('[data-parameter="multiplier"]', '2.5')
    click('[data-select="pivots"]')
    expect(getSelect('[data-parameter="period"]').options).toHaveLength(3)
    change('[data-parameter="period"]', '1M')
    click('[data-select="qqe"]')
    expect(getInput('[data-parameter="multiplier"]').value).toBe('4.236')
    expect(getInput('[data-parameter="multiplier"]').step).toBe('0.001')
    click('[data-action="save"]')
    expect(current.indicators[0]?.parameters).toEqual({ timeframe: '4h', fast: 8, slow: 26, signal: 9 })
    expect(current.indicators[1]?.parameters).toEqual({ timeframe: '1w', period: 10, multiplier: 2.5 })
    expect(current.indicators[2]?.parameters).toEqual({ period: '1M' })
    expect(current.indicators[3]?.parameters).toEqual({ period: 14, smoothing: 5, multiplier: 4.236 })
  })

  it('全部可用指标的参数与每种曲线颜色都有标签，算法差异说明仅在目录内展示', () => {
    const indicators = indicatorDefinitions.flatMap(item => item.kind === null ? [] : [createIndicatorInstance(item.kind)])
    mount({ ...defaultIndicatorPreferences(), indicators })
    expect(root.querySelectorAll('.indicator-toolbar button')).toHaveLength(2)
    expect(root.textContent).not.toContain('因果核平滑')
    click('[data-action="settings"]')
    for (const indicator of indicators) {
      click(`[data-select="${indicator.kind}"]`)
      expect(root.querySelectorAll('[data-parameter]')).toHaveLength(Object.keys(indicator.parameters).length)
      expect(root.querySelectorAll('[data-color]')).toHaveLength(indicator.colors.length)
      for (const input of root.querySelectorAll('[data-parameter], [data-color]')) {
        expect(input.closest('label')?.querySelector('span')?.textContent).toBeTruthy()
        expect(input.closest('label')?.textContent).not.toContain('undefined')
      }
      if (indicator.kind === 'patterns') {
        expect(getInput('[data-parameter="tolerance"]').closest('label')?.textContent).toContain('价格容差（%）')
      }
    }
    click('[data-action="save"]')
    expect(current.indicators).toHaveLength(75)
    click('[data-action="catalog"]')
    click('[data-category="classic"]')
    expect(get('[data-catalog-row="sma"]').textContent).toContain('简单移动平均')
    expect(get('[data-catalog-row="nw-envelope"]').textContent).toContain('因果核平滑')
    expect(get('[data-catalog-row="volume-ratio"]').textContent).toContain('前N根已完成柱')
    expect(get('[data-catalog-row="vfi"]').textContent).toContain('VFI')
    expect(root.querySelectorAll('.indicator-toolbar button')).toHaveLength(2)
  })

  it('复合指标的差值柱使用通用图例，避免显示成MACD柱', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('smi-ergodic')] })
    controls.setResults([{ algorithmVersion: 1, kind: 'smi-ergodic', placement: 'pane', status: 'ready', reason: null,
      series: [{ key: 'histogram', type: 'histogram', colorIndex: 2, points: [{ openTime: 1000, value: 1.5, confirmedAt: 1999 }] }],
      directions: [], regions: [], candles: [], unit: null, anchorTime: null }])
    manage()
    expect(get('[data-values="smi-ergodic"]').textContent).toContain('差值柱 1.5')
    expect(get('[data-values="smi-ergodic"]').textContent).not.toContain('MACD柱')
  })

  it('挤压状态点不带价格单位，动量柱保留报价单位', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('squeeze')] })
    controls.setResults([{ algorithmVersion: 1, kind: 'squeeze', placement: 'pane', status: 'ready', reason: null,
      series: [
        { key: 'momentum', type: 'histogram', colorIndex: 0, points: [{ openTime: 1000, value: 1.5, confirmedAt: 1999 }] },
        { key: 'squeeze-state', type: 'points', colorIndex: 4, points: [{ openTime: 1000, value: 0, confirmedAt: 1999 }] },
      ], directions: [], regions: [], candles: [], unit: 'USDT', anchorTime: null }])
    manage()
    expect(get('[data-values="squeeze"]').textContent).toContain('动量柱 1.5 USDT')
    expect(get('[data-values="squeeze"]').textContent).toContain('挤压状态 0')
    expect(get('[data-values="squeeze"]').textContent).not.toContain('挤压状态 0 USDT')
  })

  it('一目云只显示方向、范围和暂定标记，不继承FVG回填状态', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('ichimoku'), createIndicatorInstance('fvg')] })
    const regions = [
      { from: 1000, to: 3000, lower: 9, upper: 11, direction: 'up' as const, confirmedAt: 1999, status: 'open' as const },
      { from: 2000, to: 3000, lower: 13, upper: 15, direction: 'down' as const, confirmedAt: 2999, status: 'touched' as const },
    ]
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'ichimoku', placement: 'overlay', status: 'ready', reason: null,
      series: [], directions: [], regions, candles: [], unit: 'USDT', anchorTime: null }
    controls.setResults([result, { ...result, kind: 'fvg', unit: null }])
    manage()
    expect(get('[data-values="ichimoku"]').textContent).toContain('多头云 9–11')
    expect(get('[data-values="ichimoku"]').textContent).toContain('空头云 13–15')
    expect(get('[data-values="ichimoku"]').textContent).toContain('暂定')
    expect(get('[data-values="ichimoku"]').textContent).not.toContain('回填')
    expect(get('[data-values="fvg"]').textContent).toContain('未回填')
    expect(get('[data-values="fvg"]').textContent).toContain('部分回填')
    controls.setCrosshair(1000)
    expect(get('[data-values="ichimoku"]').textContent).toBe('多头云 9–11')
  })

  it('新增特色参数有专属动量和开盘窗口选择，三个来源周期独立保存', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('alphatrend'),
      createIndicatorInstance('opening-range'), createIndicatorInstance('multi-timeframe-structure')] })
    openIndicatorSettings('alphatrend')
    expect([...getSelect('[data-parameter="momentum"]').options].map(item => item.value)).toEqual(['mfi', 'rsi'])
    change('[data-parameter="momentum"]', 'rsi')
    click('[data-select="opening-range"]')
    expect([...getSelect('[data-parameter="minutes"]').options].map(item => item.value)).toEqual(['15', '30', '60', '120', '240'])
    change('[data-parameter="minutes"]', '30')
    click('[data-select="multi-timeframe-structure"]')
    change('[data-parameter="period1"]', '4h')
    change('[data-parameter="period2"]', '1d')
    change('[data-parameter="period3"]', '1w')
    click('[data-action="save"]')
    expect(current.indicators[0]?.parameters).toEqual({ period: 14, multiplier: 1, momentum: 'rsi' })
    expect(current.indicators[1]?.parameters).toEqual({ minutes: 30 })
    expect(current.indicators[2]?.parameters).toEqual({ period1: '4h', period2: '1d', period3: '1w', left: 3, right: 3 })
  })

  it('SMT参考合约使用文本参数保存，免费来源设置保留金额和分桶范围', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('smt-divergence'),
      createIndicatorInstance('large-orders'), createIndicatorInstance('orderbook-profile'), createIndicatorInstance('max-pain')] })
    openIndicatorSettings('smt-divergence')
    expect(getInput('[data-parameter="peerSymbol"]').type).toBe('text')
    expect(getInput('[data-parameter="peerSymbol"]').maxLength).toBe(80)
    change('[data-parameter="peerSymbol"]', 'BNBUSDT')
    change('[data-parameter="left"]', '200')
    click('[data-select="large-orders"]')
    expect(getInput('[data-parameter="threshold"]').min).toBe('100')
    change('[data-parameter="threshold"]', '250000.5')
    click('[data-select="orderbook-profile"]')
    expect(getInput('[data-parameter="bins"]').min).toBe('4')
    expect(getInput('[data-parameter="rangePercent"]').max).toBe('50')
    change('[data-parameter="rangePercent"]', '0.5')
    click('[data-select="max-pain"]')
    expect(getInput('[data-parameter="expiryRank"]').max).toBe('5')
    change('[data-parameter="expiryRank"]', '2')
    click('[data-action="save"]')
    expect(current.indicators[0]?.parameters).toEqual({ peerSymbol: 'BNBUSDT', left: 200, right: 3, minSeparation: 5, maxSeparation: 60 })
    expect(current.indicators[1]?.parameters).toEqual({ threshold: 250000.5 })
    expect(current.indicators[2]?.parameters).toEqual({ bins: 24, rangePercent: 0.5 })
    expect(current.indicators[3]?.parameters).toEqual({ expiryRank: 2 })
  })

  it('免费目录按真实来源命名，原参考名称仍能搜索到对应入口', () => {
    mount()
    click('[data-action="catalog"]')
    const names = [
      ['large-orders', '主力大额挂单', '大额挂单'],
      ['spot-net-inflow', '资金净流入(现货)', '现货主动买卖成交额差'],
      ['liquidity-heatmap', '流动性热图', '盘口采样热图'],
      ['limit-order-heatmap', '限价单数量热力(现价深度)', '挂单量热力'],
      ['large-order-net-positions', '大额挂单净多头&净空头', '大额买卖挂单差'],
      ['max-pain', '最大痛点', '币安期权最大痛点'],
    ] as const
    for (const [id, reference, name] of names) {
      change('[data-search]', reference)
      expect(get(`[data-catalog-row="${id}"] strong`).textContent).toBe(name)
      expect(getButton(`[data-add="${id}"]`).disabled).toBe(false)
    }
    click('[data-add="max-pain"]')
    manage()
    change('[data-search]', '最大痛点')
    expect(get('[data-indicator-row="max-pain"]').textContent).toContain('币安期权最大痛点')
  })

  it('免费指标只展示已知时刻的最新摘要，不把所有热图单元塞入管理列表', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('footprint')] })
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'footprint', placement: 'overlay', status: 'ready', reason: null,
      series: [], directions: [], regions: [], candles: [], unit: null, anchorTime: null,
      heatmap: { mode: 'footprint', unit: 'BTC', cells: [{ from: 1000, to: 2000, lower: 100, upper: 101,
        buy: 9999, sell: 8888, value: 18887, colorIndex: 0, confirmedAt: 2000 }] },
      summaries: [
        { key: 'buy-volume', value: 2, unit: 'BTC', observedAt: 1000 },
        { key: 'buy-volume', value: 3, unit: 'BTC', observedAt: 2000 },
        { key: 'buy-volume', value: 1, unit: 'BTC', observedAt: 500 },
        { key: 'sell-volume', value: 1, unit: 'BTC', observedAt: 2000 },
        { key: 'tpo-count', value: 8, unit: null, observedAt: 2000 },
        { key: 'buy-volume', value: 9, unit: 'BTC', observedAt: 3000 },
      ] }
    controls.setResults([result])
    controls.setCrosshair(1000, 2499)
    manage()
    const values = get('[data-values="footprint"]')
    expect(values.textContent).toContain('主动买入成交量 3 BTC')
    expect(values.textContent).toContain('主动卖出成交量 1 BTC')
    expect(values.textContent).toContain('TPO访问计数 8')
    expect(values.textContent).not.toContain('主动买入成交量 2')
    expect(values.textContent).not.toContain('主动买入成交量 9')
    expect(values.textContent).not.toContain('9999')
    controls.setCrosshair(1000, 499)
    expect(values.textContent).toBe('—')
    controls.setCrosshair(null, 3499)
    expect(values.textContent).toContain('主动买入成交量 9 BTC')
  })

  it('波段回归与POC按整段形成时刻过滤历史数值，经典指标保留原暂定规则', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('swing-volume-profile'), createIndicatorInstance('ma')] })
    const points = [{ openTime: 1000, value: 10, confirmedAt: 2499 }, { openTime: 2000, value: 12, confirmedAt: 2499 }]
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'swing-volume-profile', placement: 'overlay', status: 'ready', reason: null,
      series: [
        { key: 'regression', type: 'line', colorIndex: 0, points },
        { key: 'poc', type: 'line', colorIndex: 2, points },
      ], directions: [], regions: [], candles: [], unit: 'USDT', anchorTime: null }
    controls.setResults([result, { ...result, kind: 'ma', series: [{ key: 'ma1', type: 'line', colorIndex: 0,
      points: [{ openTime: 1000, value: 11, confirmedAt: 2999 }] }] }])
    controls.setCrosshair(1000, 1999)
    manage()
    expect(get('[data-values="swing-volume-profile"]').textContent).toBe('回归线 — · POC —')
    expect(get('[data-values="ma"]').textContent).toContain('均线1 11 USDT')
    expect(get('[data-values="ma"]').textContent).toContain('暂定')
    controls.setCrosshair(1000, 2499)
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('回归线 10 USDT')
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('POC 10 USDT')
    controls.setCrosshair(null, 2500)
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('回归线 12 USDT')
    controls.setCrosshair(3000, 3499)
    expect(get('[data-values="swing-volume-profile"]').textContent).toBe('回归线 — · POC —')
    controls.setResults([{ ...result, series: [{ key: 'volume', type: 'histogram', colorIndex: 0,
      points: [{ openTime: 1000, value: 5, confirmedAt: 2999 }] }] }])
    controls.setCrosshair(1000, 1999)
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('成交量 5 USDT')
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('暂定')
  })

  it('波段锚点不足使用摆动确认说明，保留VWAP当日锚点的独立原因', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('swing-volume-profile'), createIndicatorInstance('vwap')] })
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'swing-volume-profile', placement: 'overlay', status: 'warming',
      reason: 'swing-anchor-incomplete', series: [], directions: [], regions: [], candles: [], unit: null, anchorTime: null }
    controls.setResults([result, { ...result, kind: 'vwap', reason: 'anchor-incomplete' }])
    manage()
    expect(get('[data-values="swing-volume-profile"]').textContent).toContain('尚未取得回看窗口内已确认的摆动锚点。')
    expect(get('[data-values="swing-volume-profile"]').textContent).not.toContain('当日锚点')
    expect(get('[data-values="vwap"]').textContent).toContain('当日锚点数据不足')
  })

  it('足迹统计、波段POC和期权痛点同键摘要只显示一次，未来摘要不替代已知结果', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('footprint-statistics'),
      createIndicatorInstance('swing-volume-profile'), createIndicatorInstance('max-pain')] })
    const base: IndicatorResult = { algorithmVersion: 1, kind: 'footprint-statistics', placement: 'pane', status: 'ready', reason: null,
      directions: [], regions: [], candles: [], unit: 'BTC', anchorTime: null, series: [
        { key: 'buy-volume', type: 'histogram', colorIndex: 0, points: [] },
        { key: 'sell-volume', type: 'histogram', colorIndex: 1, points: [] },
        { key: 'delta', type: 'histogram', colorIndex: 2, points: [] },
      ], summaries: [
        { key: 'buy-volume', value: 300, unit: 'BTC', observedAt: 2000 },
        { key: 'sell-volume', value: 100, unit: 'BTC', observedAt: 2000 },
        { key: 'delta', value: 200, unit: 'BTC', observedAt: 2000 },
      ] }
    controls.setResults([base,
      { ...base, kind: 'swing-volume-profile', placement: 'overlay', unit: 'USDT', series: [
        { key: 'regression', type: 'line', colorIndex: 0, points: [{ openTime: 1000, value: 9, confirmedAt: 2999 }] },
        { key: 'poc', type: 'line', colorIndex: 2, points: [{ openTime: 1000, value: 8, confirmedAt: 2999 }] },
      ], summaries: [{ key: 'regression', value: 11, unit: 'USDT', observedAt: 2000 }, { key: 'poc', value: 12, unit: 'USDT', observedAt: 2000 }] },
      { ...base, kind: 'max-pain', placement: 'overlay', unit: 'USDT', series: [
        { key: 'max-pain', type: 'line', colorIndex: 0, points: [{ openTime: 1000, value: 100, confirmedAt: 1000 }] },
      ], summaries: [{ key: 'max-pain', value: 110, unit: 'USDT', observedAt: 2000 }] },
    ])
    controls.setCrosshair(null, 2499)
    manage()
    const statistics = get('[data-values="footprint-statistics"]')
    expect(statistics.textContent).toBe('主动买入成交量 300 BTC · 主动卖出成交量 100 BTC · 成交量Delta 200 BTC')
    expect(get('[data-values="swing-volume-profile"]').textContent).toBe('回归线 11 USDT · POC 12 USDT')
    expect(get('[data-values="max-pain"]').textContent).toBe('最大痛点 110 USDT')
    controls.setCrosshair(1000, 1500)
    expect(statistics.textContent).toBe('主动买入成交量 — · 主动卖出成交量 — · 成交量Delta —')
    expect(get('[data-values="swing-volume-profile"]').textContent).toBe('回归线 — · POC —')
    expect(get('[data-values="max-pain"]').textContent).toBe('最大痛点 100 USDT')
  })

  it('信号、线段、区域与结构面板按已知时刻显示，不透露未来强度和失效状态', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('support-resistance'), createIndicatorInstance('multi-timeframe-structure')] })
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'support-resistance', placement: 'overlay', status: 'ready', reason: null,
      series: [], directions: [], regions: [], candles: [], unit: 'USDT', anchorTime: null,
      markers: [{ id: 'buy', openTime: 1000, value: 10, confirmedAt: 1500, labelKey: 'buy', direction: 'up', colorIndex: 0 }],
      segments: [{ id: 'line', from: 1000, to: 3000, fromValue: 9, toValue: 11, confirmedAt: 1500, labelKey: 'trend-support', direction: 'up', colorIndex: 0 }],
      zones: [{ id: 'support', from: 1000, to: 2200, lower: 9, upper: 11, kind: 'support', confirmedAt: 1500,
        strength: 3, updatedAt: 2200, status: 'invalidated', colorIndex: 0 }] }
    const structure: IndicatorResult = { ...result, kind: 'multi-timeframe-structure', markers: [], segments: [], zones: [], unit: null,
      structure: [
        { interval: '1h', status: 'ready', points: [{ openTime: 1000, trend: 'up', confirmedAt: 1500 }, { openTime: 2000, trend: 'down', confirmedAt: 2200 }] },
        { interval: '4h', status: 'warming', points: [] }, { interval: '1d', status: 'error', points: [] },
      ] }
    controls.setResults([result, structure])
    controls.setCrosshair(1000, 1999)
    manage()
    const support = get('[data-values="support-resistance"]')
    expect(support.textContent).toContain('买入 10')
    expect(support.textContent).toContain('已确认')
    expect(support.textContent).toContain('上升支撑线 9–11')
    expect(support.textContent).toContain('支撑 9–11 有效')
    expect(support.textContent).not.toContain('触碰强度')
    expect(support.textContent).not.toContain('已失效')
    expect(support.textContent).not.toContain('回填')
    expect(get('[data-values="multi-timeframe-structure"]').textContent).toContain('1小时 多头')
    expect(get('[data-values="multi-timeframe-structure"]').textContent).toContain('4小时 预热中')
    expect(get('[data-values="multi-timeframe-structure"]').textContent).toContain('1日 读取失败')
    controls.setCrosshair(1000, 1499)
    expect(support.textContent).toBe('—')
    expect(get('[data-values="multi-timeframe-structure"]').textContent).not.toContain('多头')
    controls.setCrosshair(2000, 2499)
    expect(support.textContent).toContain('支撑 9–11 已失效')
    expect(support.textContent).toContain('触碰强度 3')
    expect(get('[data-values="multi-timeframe-structure"]').textContent).toContain('1小时 空头')
    controls.setCrosshair(null)
    expect(support.textContent).toContain('买入 10')
    expect(support.textContent).toContain('触碰强度 3')
    controls.setResults([result, { ...structure, structure: [{ interval: '1h', status: 'ready',
      points: [{ openTime: 2000, trend: 'neutral', confirmedAt: 2200 }] }] }])
    expect(get('[data-values="multi-timeframe-structure"]').textContent).toContain('1小时 震荡')
  })

  it('设置草稿取消不修改生效偏好，保存验证范围与快慢周期', () => {
    mount()
    const original = structuredClone(current)
    openIndicatorSettings('macd')
    change('[data-parameter="fast"]', '30')
    click('[data-action="save"]')
    expect(root.textContent).toContain('参数或样式无效')
    expect(persist).not.toHaveBeenCalled()
    expect(get('[role="dialog"]').innerHTML).toMatchSnapshot()
    change('[data-parameter="fast"]', '8')
    change('[data-color="0"]', '#112233')
    change('[data-line-width]', '3')
    click('[data-action="cancel"]')
    expect(current).toEqual(original)
    openIndicatorSettings('macd')
    expect(getInput('[data-parameter="fast"]').value).toBe('12')
    change('[data-parameter="fast"]', '8')
    change('[data-color="0"]', '#112233')
    change('[data-line-width]', '3')
    click('[data-action="save"]')
    const macd = current.indicators.find(item => item.kind === 'macd')!
    expect(macd.parameters).toEqual({ fast: 8, slow: 26, signal: 9 })
    expect(macd.colors[0]).toBe('#112233')
    expect(macd.lineWidth).toBe(3)
    expect(root.querySelector('[role="dialog"]')).toBeNull()
    expect(original.indicators.find(item => item.kind === 'macd')!.colors[0]).not.toBe('#112233')
  })

  it('主图样式保存且失败时继续当前操作，重置仅影响选中项目', () => {
    mount(defaultIndicatorPreferences(), '浏览器存储不可用')
    expect(root.textContent).toContain('浏览器存储不可用')
    persist.mockImplementation((value) => { current = value; return false })
    click('[data-action="settings"]')
    change('[data-chart="timezone"]', 'local')
    change('[data-chart="background"]', '#123456')
    getInput('[data-chart="showVerticalGrid"]').click()
    click('[data-select="boll"]')
    change('[data-parameter="period"]', '25')
    click('[data-action="reset"]')
    expect(getInput('[data-parameter="period"]').value).toBe('20')
    click('[data-action="save"]')
    expect(current.chart.timezone).toBe('local')
    expect(current.chart.background).toBe('#123456')
    expect(current.chart.showVerticalGrid).toBe(false)
    expect(root.textContent).toContain('当前设置已生效')
    click('[data-action="settings"]')
    click('[data-action="reset"]')
    click('[data-action="save"]')
    expect(current.chart).toEqual(defaultIndicatorPreferences().chart)
  })

  it('UTC显示偏好保存后重新打开仍选中，取消草稿保留UTC，重置保存后恢复本地默认', () => {
    mount()
    click('[data-action="settings"]')
    expect(getSelect('[data-chart="timezone"]').value).toBe('local')
    change('[data-chart="timezone"]', 'utc')
    click('[data-action="save"]')
    expect(current.chart.timezone).toBe('utc')

    click('[data-action="settings"]')
    const timezone = getSelect('[data-chart="timezone"]')
    expect(timezone.value).toBe('utc')
    expect(timezone.querySelector<HTMLOptionElement>('[value="utc"]')!.selected).toBe(true)
    expect(timezone.querySelector<HTMLOptionElement>('[value="local"]')!.selected).toBe(false)
    change('[data-chart="timezone"]', 'local')
    click('[data-action="cancel"]')
    expect(current.chart.timezone).toBe('utc')

    click('[data-action="settings"]')
    expect(getSelect('[data-chart="timezone"]').value).toBe('utc')
    click('[data-action="reset"]')
    expect(getSelect('[data-chart="timezone"]').value).toBe('local')
    expect(current.chart.timezone).toBe('utc')
    click('[data-action="save"]')
    expect(current.chart.timezone).toBe('local')
  })

  it('隐藏、移除和调整副图顺序保留其余配置，打开时可键盘取消', () => {
    mount()
    manage()
    click('[data-hide="volume"]')
    expect(current.indicators[0]!.visible).toBe(false)
    expect(get('[data-indicator-row="volume"]').textContent).toContain('显示')
    click('[data-hide="volume"]')
    expect(root.querySelector('[data-up="boll"]')).toBeNull()
    click('[data-down="volume"]')
    expect(current.indicators.map(item => item.kind)).toEqual(['macd', 'boll', 'volume', 'kdj'])
    click('[data-up="volume"]')
    expect(current.indicators[0]!.kind).toBe('volume')
    click('[data-remove="kdj"]')
    expect(current.indicators.map(item => item.kind)).not.toContain('kdj')
    click('[data-action="settings"]')
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(root.querySelector('[role="dialog"]')).toBeNull()
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })

  it('十字线按真实时间显示数值、暂定、方向、锚点和不足状态', () => {
    mount({ ...defaultIndicatorPreferences(), chart: { ...defaultIndicatorPreferences().chart, timezone: 'utc' },
      indicators: [...defaultIndicatorPreferences().indicators,
        createIndicatorInstance('supertrend'), createIndicatorInstance('obv')] })
    const result: IndicatorResult = { algorithmVersion: 1, kind: 'macd', placement: 'pane', status: 'ready', reason: null,
      series: [{ key: 'dif', type: 'line', colorIndex: 0, points: [
        { openTime: 1000, value: 1.25, confirmedAt: 1999 }, { openTime: 2000, value: 2.5, confirmedAt: 2999 }] }],
      directions: [], regions: [], candles: [], unit: 'USDT', anchorTime: null }
    controls.setResults([result, { ...result, kind: 'volume', status: 'warming', reason: 'not-enough-data', series: [] },
      { ...result, kind: 'boll', status: 'loading', reason: 'source-pending', series: [] },
      { ...result, kind: 'kdj', status: 'unavailable', reason: 'unsupported-interval', series: [] },
      { ...result, kind: 'supertrend', directions: [{ openTime: 2000, value: 'down', confirmedAt: 2999 }], series: [] },
      { ...result, kind: 'obv', status: 'error', reason: 'source-error', series: [], anchorTime: 1000 }])
    manage()
    expect(get('[data-values="macd"]').textContent).toContain('DIF 2.5 USDT')
    expect(get('[data-values="macd"]').textContent).toContain('暂定')
    expect(get('[data-values="supertrend"]').textContent).toContain('空头')
    expect(get('[data-values="volume"]').textContent).toContain('预热')
    expect(get('[data-values="boll"]').textContent).toContain('读取中')
    expect(get('[data-values="kdj"]').textContent).toContain('不可用')
    expect(get('[data-values="obv"]').textContent).toContain('锚点')
    controls.setCrosshair(1000)
    expect(get('[data-values="macd"]').textContent).toContain('DIF 1.25 USDT')
    expect(get('[data-values="supertrend"]').textContent).not.toContain('空头')
    controls.setCrosshair(1500)
    expect(get('[data-values="macd"]').textContent).toContain('—')
    controls.setCrosshair(null)
    expect(get('[data-values="macd"]').textContent).toContain('DIF 2.5 USDT')
    expect(root.innerHTML).toMatchSnapshot()
  })

  it('未启用指标时显示空状态和目录空搜索状态，卸载后停止处理事件', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [] })
    manage()
    expect(root.textContent).toContain('尚未添加指标')
    click('[data-action="catalog"]')
    click('[data-category="favorites"]')
    expect(root.textContent).toContain('没有符合条件的指标')
    change('[data-search]', '不存在')
    click('[data-action="close"]')
    click('[data-action="settings"]')
    expect(root.innerHTML).toMatchSnapshot()
    controls.dispose()
    expect(root.childElementCount).toBe(0)
    controls.setResults([])
    controls.setCrosshair(null)
    root.dispatchEvent(new Event('click', { bubbles: true }))
    expect(root.childElementCount).toBe(0)
  })

  it('无计算参数的指标和高周期选项保留完整颜色与参数设置', () => {
    mount({ ...defaultIndicatorPreferences(), indicators: [createIndicatorInstance('fvg'), createIndicatorInstance('higher-candles'),
      createIndicatorInstance('previous-levels'), createIndicatorInstance('chandelier'), createIndicatorInstance('ma')] })
    openIndicatorSettings('fvg')
    expect(root.textContent).toContain('此指标没有计算参数')
    change('[data-color="1"]', '#654321')
    click('[data-select="higher-candles"]')
    expect(getSelect('[data-parameter="period"]').options).toHaveLength(5)
    change('[data-parameter="period"]', '4h')
    click('[data-select="previous-levels"]')
    expect(getSelect('[data-parameter="period"]').options).toHaveLength(3)
    change('[data-parameter="period"]', '1w')
    click('[data-select="chandelier"]')
    change('[data-parameter="multiplier"]', '2.5')
    click('[data-action="save"]')
    expect(current.indicators[0]!.colors[1]).toBe('#654321')
    expect(current.indicators[1]!.parameters).toEqual({ period: '4h' })
    expect(current.indicators[2]!.parameters).toEqual({ period: '1w' })
    expect(current.indicators[3]!.parameters).toEqual({ period: 22, multiplier: 2.5 })
    click('[data-action="settings"]')
    getInput('[data-chart="showHorizontalGrid"]').click()
    change('[data-chart="gridColor"]', '#123456')
    change('[data-chart="upColor"]', '#234567')
    change('[data-chart="downColor"]', '#345678')
    change('[data-chart="crosshairColor"]', '#456789')
    change('[data-chart="axisTextColor"]', '#567890')
    click('[data-action="save"]')
    expect(current.chart).toMatchObject({ showHorizontalGrid: false, gridColor: '#123456', upColor: '#234567',
      downColor: '#345678', crosshairColor: '#456789', axisTextColor: '#567890' })
  })

  it('区间与高周期K线显示真实价格、确认状态和本地化锚点', () => {
    mount({ ...defaultIndicatorPreferences(), chart: { ...defaultIndicatorPreferences().chart, timezone: 'local' },
      indicators: [createIndicatorInstance('fvg'), createIndicatorInstance('higher-candles'), createIndicatorInstance('supertrend'), createIndicatorInstance('obv')] })
    const blank: IndicatorResult = { algorithmVersion: 1, kind: 'fvg', placement: 'overlay', status: 'ready', reason: null,
      series: [], directions: [], regions: [], candles: [], unit: null, anchorTime: null }
    const candle = { openTime: 1000, closeTime: 1999, open: 10, high: 12, low: 8, close: 11,
      volume: { value: 5, unit: 'BTC', kind: 'base-asset' as const }, quoteVolume: null, baseVolume: null }
    controls.setResults([{ ...blank, regions: [
      { from: 1000, to: 3000, lower: 9, upper: 11, direction: 'up', confirmedAt: 1999, status: 'open' },
      { from: 2000, to: 3000, lower: 13, upper: 15, direction: 'down', confirmedAt: 2999, status: 'touched' },
      { from: 2000, to: 3000, lower: 16, upper: 18, direction: 'up', confirmedAt: 2999, status: 'filled' }] },
    { ...blank, kind: 'higher-candles', candles: [{ candle, confirmedAt: 1999 }, { candle: { ...candle, openTime: 2000 }, confirmedAt: 2999 }] },
    { ...blank, kind: 'supertrend', directions: [{ openTime: 1000, value: 'up', confirmedAt: 1999 }] },
    { ...blank, kind: 'obv', anchorTime: 1000, series: [{ key: 'obv', type: 'line', colorIndex: 0, points: [{ openTime: 1000, value: 12, confirmedAt: 1999 }] }] }])
    manage()
    expect(get('[data-values="fvg"]').textContent).toContain('多头 9–11')
    expect(get('[data-values="fvg"]').textContent).toContain('空头 13–15')
    expect(get('[data-values="fvg"]').textContent).toContain('暂定')
    expect(get('[data-values="higher-candles"]').textContent).toContain('开 10 / 高 12 / 低 8 / 收 11')
    expect(get('[data-values="higher-candles"]').textContent).toContain('暂定')
    expect(get('[data-values="supertrend"]').textContent).toContain('多头')
    expect(get('[data-values="obv"]').textContent).toContain('OBV 12')
    controls.setCrosshair(1000)
    expect(get('[data-values="fvg"]').textContent).not.toContain('暂定')
    expect(get('[data-values="higher-candles"]').textContent).not.toContain('暂定')
    controls.setCrosshair(1500)
    expect(get('[data-values="higher-candles"]').textContent).toContain('开 10 / 高 12 / 低 8 / 收 11')
    controls.setCrosshair(4000)
    expect(get('[data-values="fvg"]').textContent).toBe('—')
    expect(get('[data-values="higher-candles"]').textContent).toBe('—')
    click('[data-remove="obv"]')
    controls.setResults([blank])
    expect(root.querySelector('[data-values="obv"]')).toBeNull()
  })

  it('忽略非控件事件并把关闭后的焦点还给入口', () => {
    mount()
    root.click()
    root.dispatchEvent(new Event('input', { bubbles: true }))
    const text = document.createTextNode('')
    root.append(text)
    text.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const otherInput = document.createElement('input')
    root.append(otherInput)
    otherInput.dispatchEvent(new Event('input', { bubbles: true }))
    const otherButton = document.createElement('button')
    root.append(otherButton)
    otherButton.click()
    const catalogButton = getButton('[data-action="catalog"]')
    catalogButton.focus()
    catalogButton.click()
    expect(document.activeElement).toBe(get('[data-search]'))
    click('[data-action="close"]')
    expect(document.activeElement).toBe(get('[data-action="catalog"]'))
    openIndicatorSettings('boll')
    click('[data-action="cancel"]')
    expect(document.activeElement).toBe(get('[data-action="catalog"]'))
  })

  it('弹窗键盘焦点留在当前面板内', () => {
    mount()
    click('[data-action="settings"]')
    const first = getButton('[data-action="cancel"]')
    const last = getButton('[data-action="save"]')
    last.focus()
    const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    last.dispatchEvent(forward)
    expect(forward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    first.dispatchEvent(back)
    expect(document.activeElement).toBe(last)
    first.focus()
    const normal = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    first.dispatchEvent(normal)
    expect(normal.defaultPrevented).toBe(false)
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    click('[data-action="save"]')
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    click('[data-action="catalog"]')
    click('[data-category="classic"]')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(get('[data-action="close"]'))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(root.querySelector('[role="dialog"]')).toBeNull()
  })

  it('点击遮罩取消草稿，点击面板内部保持打开', () => {
    mount()
    openIndicatorSettings('boll')
    change('[data-parameter="period"]', '25')
    get('[role="dialog"]').click()
    expect(root.querySelector('[role="dialog"]')).not.toBeNull()
    get('.indicator-dialog-backdrop').click()
    expect(root.querySelector('[role="dialog"]')).toBeNull()
    expect(persist).not.toHaveBeenCalled()
    openIndicatorSettings('boll')
    expect(getInput('[data-parameter="period"]').value).toBe('20')
  })
})
