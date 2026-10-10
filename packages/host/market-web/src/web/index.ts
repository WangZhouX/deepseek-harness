/** 独立页面入口；刷新周期由 Host 配置注入，缺失时明确停止。 */
import { text } from './locale.ts'
import { mountMarketApplication } from './router.ts'
import { readIndicatorRuntimeConfig } from './runtime-config.ts'
import type { IndicatorRuntimeConfig } from '../indicators/types.ts'

/** 仅配置读取失败时展示配置诊断，路由自身的启动错误继续由调用方观察。 */
function mountConfiguredApplication(root: HTMLElement, interval: number): void {
  let config: IndicatorRuntimeConfig
  try {
    config = readIndicatorRuntimeConfig(document)
  } catch {
    root.setAttribute('aria-busy', 'false')
    root.textContent = text.indicatorConfigInvalid
    return
  }
  mountMarketApplication(root, interval, config)
}

const root = document.querySelector<HTMLElement>('#app')
if (root === null) throw new Error('行情页面缺少根节点。')
const interval = Number(document.querySelector<HTMLMetaElement>('meta[name="market-refresh-interval"]')?.content)
if (!Number.isInteger(interval) || interval < 1000) {
  root.setAttribute('aria-busy', 'false')
  root.textContent = text.invalidConfig
} else {
  mountConfiguredApplication(root, interval)
}
