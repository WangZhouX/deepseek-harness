/** 在持久侧栏入口等待会话界面提交，再打开内置浏览器。 */
import { useEffect, useRef, useState } from 'react'
import { Button, IconPlanOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './MarketEntry.module.css'

/** 已选择的会话与持续到浏览器打开前的导航取消信号。 */
export interface MarketNavigation {
  /** 此次行情入口选择的会话。 */
  readonly sessionId: SessionId
  /** 后续导航或插件卸载后取消此次打开。 */
  readonly signal: AbortSignal
}

/** 行情入口通过插槽接收的导航能力。 */
export interface MarketEntryInjected {
  /** 选择或创建会话；导航已被替代或插件已卸载时返回 undefined。 */
  selectSession: () => Promise<MarketNavigation | undefined>
  /** 在目标会话的右侧界面已提交后打开行情网页。 */
  openMarket: (navigation: MarketNavigation) => void
  readonly hooks: {
    /** 当前右侧界面所属的会话，供框架生成选择器 Hook。 */
    readonly sidebarMounted: HostObservable<SessionId | undefined>
  }
}

/**
 * 显示行情入口和导航失败提示，并避免异步创建后的过期打开。
 * @param props - 侧栏几何、语言、导航回调与框架订阅属性。
 * @returns 可在聊天和全局面板中使用的行情按钮。
 */
export function MarketEntry({ wide, t, selectSession, openMarket, useSidebarMounted }: PropsRuntime<'sidebar.footer.action'> & PropsLocale<'trading'> & InjectFace<MarketEntryInjected>) {
  const mounted = useSidebarMounted(value => value)
  const [pending, setPending] = useState<MarketNavigation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const active = useRef(true)
  const selecting = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (pending === undefined) return
    const clear = (): void => {
      setPending(undefined)
      selecting.current = false
      setBusy(false)
    }
    if (pending.signal.aborted) { clear(); return }
    pending.signal.addEventListener('abort', clear, { once: true })
    if (mounted === pending.sessionId) {
      try { openMarket(pending) } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
      clear()
    }
    return () => { pending.signal.removeEventListener('abort', clear) }
  }, [mounted, pending, openMarket])
  const open = async (): Promise<void> => {
    if (selecting.current) return
    selecting.current = true
    setBusy(true)
    setError(undefined)
    try {
      const target = await selectSession()
      if (!active.current) return
      if (target !== undefined) setPending(target)
      else { selecting.current = false; setBusy(false) }
    } catch (failure) {
      if (!active.current) return
      selecting.current = false
      setBusy(false)
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  return <div className={css.entry}>
    <Button className={css.button} size="sm" icon={<IconPlanOutlineRegular size={18} />} disabled={busy}
      aria-label={t('market.open')} title={t('market.open')} onClick={() => { void open() }}>
      {wide ? t(busy ? 'market.opening' : 'market.open') : null}
    </Button>
    {error === undefined ? null : <p role="alert" className={css.error}>{t('market.failed', { message: error })}</p>}
  </div>
}
