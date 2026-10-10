/** 交易工作台的浏览器插件入口。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-browser/client'
import { Config } from '../config.ts'
import { MarketEntry, type MarketEntryInjected } from './MarketEntry.tsx'
import { TradingPage } from './TradingPage.tsx'
import { TradingIcon } from './TradingIcon.tsx'
import { zh, type TradingKey } from './locales.ts'

const NS = 'trading'
const PANEL_ID = 'trading' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** 交易工作台的欢迎页与导航文案。 */
    trading: TradingKey
  }
}

/** 行情入口所需的官方界面与会话服务。 */
export const inject = ['slots', 'locale', 'layout', 'sessions', 'uiWorkspace', 'sidebarRight']

/**
 * 注册中文欢迎页与行情入口，保留官方聊天的默认选择。
 * @param ctx - 浏览器插件上下文。
 */
export function apply(ctx: Context): void {
  const config = Config((globalThis as { __DSH_TRADING_CONFIG__?: unknown }).__DSH_TRADING_CONFIG__ ?? {})
  if (new URL(config.marketUrl).origin === location.origin) throw new Error('marketUrl 必须与 DSH 页面使用不同来源。')
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'ui-trading：取消导航')
  ctx.effect(() => ctx.locale.register(NS, { zh, en: zh }), 'ui-trading：中文词典')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, TradingPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 0,
    locale: NS,
    label: () => t('panel.title'),
  }, TradingIcon))
  ctx.slots.inject('sidebar.footer.action', () => {
    const entryLifetime = new AbortController()
    const entrySignal = AbortSignal.any([lifetime.signal, entryLifetime.signal])
    const unregister = ctx.slots.register({
      name: 'sidebar.footer.action', id: 'trading-market', locale: NS,
      inject: (): MarketEntryInjected => ({
        selectSession: async () => {
          const navigation = AbortSignal.any([ctx.layout.beginNavigation(), entrySignal])
          const current = Object.values(ctx.sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
          const target = current?.id ?? await ctx.sessions.create()
          if (navigation.aborted) return undefined
          ctx.uiWorkspace.openSession(target)
          // openSession 会结束前一导航；从已完成的选择开始保留等待界面提交的取消信号。
          return { sessionId: target, signal: AbortSignal.any([ctx.layout.beginNavigation(), entrySignal]) }
        },
        openMarket: (navigation) => {
          if (navigation.signal.aborted || ctx.sidebarRight.mounted.getSnapshot() !== navigation.sessionId) return
          ctx.sidebarRight.openTab('browser', { params: { url: config.marketUrl } })
        },
        hooks: { sidebarMounted: ctx.sidebarRight.mounted },
      }),
    }, MarketEntry)
    return () => { entryLifetime.abort(); unregister() }
  })
}
