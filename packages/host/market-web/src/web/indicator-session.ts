/** 详情页指标计算、偏好和辅助来源的独立资源拥有者。 */
import type { MarketCandles } from '@deepseek-ai/dsh-host-market-binance'
import { createIndicatorEngine } from '../indicators/engine.ts'
import type { DetailQuery } from './detail-data.ts'
import type { IndicatorFrame, IndicatorPreferences, IndicatorResult, IndicatorRuntimeConfig } from '../indicators/types.ts'
import { IndicatorDataController } from './indicator-data.ts'
import { mountIndicatorControls } from './indicator-panel.ts'
import { loadIndicatorPreferences, saveIndicatorPreferences } from './indicator-preferences.ts'
import { text } from './locale.ts'

/** 样式、收藏和副图顺序不改变公式输入，参数键顺序也不影响签名。 */
function mathematics(preferences: IndicatorPreferences): string {
  return JSON.stringify(preferences.indicators.map(instance => JSON.stringify([
    instance.kind, instance.visible, Object.entries(instance.parameters).sort(([left], [right]) => left.localeCompare(right)),
  ])).sort())
}

/** 详情页交给指标会话的更新与释放接口。 */
export interface IndicatorSession {
  /**
   * 发布真实市场窗口；reset表示数据源重新加载。
   * @param market - 当前合约和周期的真实K线。
   * @param reset - 是否从重载窗口重建计算代次。
   */
  update(market: MarketCandles, reset: boolean): void
  /**
   * 定位控件数值；null恢复最新柱。
   * @param time - 毫秒开盘时间或null。
   */
  setCrosshair(time: number | null): void
  /** 释放控件、辅助请求和公式状态，可重复调用。 */
  dispose(): void
}

/**
 * 挂载指标会话，首次市场更新之前不采集辅助数据。
 * @param container - 指标控件的独占容器。
 * @param query - 当前产品、完整合约和周期。
 * @param config - 已校验的计算与采集资源配置。
 * @param publish - 将缓存结果和当前偏好交给图表。
 * @param document - 所属浏览器文档。
 * @returns 市场更新、十字线及释放操作。
 */
export function mountIndicatorSession(
  container: HTMLElement,
  query: DetailQuery,
  config: IndicatorRuntimeConfig,
  publish: (results: readonly IndicatorResult[], preferences: IndicatorPreferences) => void,
  document: Document,
): IndicatorSession {
  const browserWindow = document.defaultView
  if (browserWindow === null) throw new Error(text.detail.missingWindow)
  let storage: Storage | null
  try {
    storage = browserWindow.localStorage
  } catch {
    storage = null
  }
  const loaded = loadIndicatorPreferences(storage)
  let preferences = loaded.preferences
  let signature = mathematics(preferences)
  let frame: IndicatorFrame | null = null
  let results: readonly IndicatorResult[] = []
  let lastReset: MarketCandles | null = null
  let hovered: number | null = null
  let revision = 0
  let disposed = false
  const engine = createIndicatorEngine(config)
  // Controller只在update后发布，因此所有控件在第一个frame到达前已经建立。
  const auxiliary = new IndicatorDataController(query, config, (next) => {
    frame = next
    results = engine.calculate(next, preferences.indicators)
    controls.setResults(results)
    updateCrosshair()
    publish(results, preferences)
  }, document)
  const controls = mountIndicatorControls(container, {
    config, preferences, storageError: loaded.storageError,
    onChange(next) {
      const nextSignature = mathematics(next)
      const changed = signature !== nextSignature
      signature = nextSignature
      preferences = next
      const saved = saveIndicatorPreferences(storage, preferences)
      if (changed && frame !== null) {
        const market = frame.market
        const pending = ++revision
        // 控件在onChange返回后才生成新增指标行，数学更新等待该次渲染完成。
        queueMicrotask(() => {
          if (disposed || pending !== revision) return
          auxiliary.update(market, preferences.indicators, false)
        })
      } else publish(results, preferences)
      return saved
    },
  })
  function updateCrosshair(): void {
    const time = hovered ?? frame?.market.candles.at(-1)?.openTime ?? null
    const selected = frame?.market.candles.find(candle => candle.openTime === time)
    // 价格按开盘坐标查找，闭合事件则以该基础柱收盘后的可知时刻判断。
    const knownAt = frame === null ? undefined
      : hovered === null || selected === undefined ? frame.now : Math.min(frame.now, selected.closeTime + 1)
    controls.setCrosshair(time, knownAt)
  }
  publish(results, preferences)
  return {
    update(market, reset) {
      if (disposed) return
      if (frame !== null && frame.market === market && (!reset || lastReset === market)) return
      revision++
      if (reset) lastReset = market
      auxiliary.update(market, preferences.indicators, reset)
    },
    setCrosshair(time) { hovered = time; updateCrosshair() },
    dispose() {
      if (disposed) return
      disposed = true
      auxiliary.dispose()
      engine.dispose()
      controls.dispose()
    },
  }
}
