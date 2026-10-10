// @vitest-environment jsdom
/** 使用官方插槽运行时检查导航回调的失败恢复和等待提交取消。 */
import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '../src/client/index.ts'
import { MarketEntry, type MarketEntryInjected, type MarketNavigation } from '../src/client/MarketEntry.tsx'
import { zh } from '../src/client/locales.ts'

const id = 'market-entry-component' as SessionId
const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map(runtime => runtime.dispose()))
})

async function entry(callbacks: Pick<MarketEntryInjected, 'selectSession' | 'openMarket'>, initial?: SessionId) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.register('trading', { zh, en: zh })
  const mounted = createSnapshotStore<SessionId | undefined>(initial)
  await runtime.declare({ 'sidebar.footer.action': { kind: 'list', scope: 'root' } })
  runtime.slots.register({
    name: 'sidebar.footer.action', id: 'market-entry-test', locale: 'trading',
    inject: (): MarketEntryInjected => ({ ...callbacks, hooks: { sidebarMounted: mounted } }),
  }, MarketEntry)
  return { runtime, mounted, ...runtime.renderSlot('sidebar.footer.action', { wide: true }) }
}

it.each([new Error('测试创建失败'), '测试创建失败'])('导航回调拒绝时显示错误并允许重试：%s', async (failure) => {
  const navigation: MarketNavigation = { sessionId: id, signal: new AbortController().signal }
  const selectSession = vi.fn<MarketEntryInjected['selectSession']>()
    .mockRejectedValueOnce(failure).mockResolvedValue(navigation)
  const openMarket = vi.fn<MarketEntryInjected['openMarket']>()
  const { view } = await entry({ selectSession, openMarket }, id)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('无法打开行情：测试创建失败') })
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(openMarket).toHaveBeenCalledExactlyOnceWith(navigation) })
  expect(view.queryByRole('alert')).toBeNull()
})

it.each([new Error('测试浏览器不可用'), '测试浏览器不可用'])('浏览器打开回调失败后恢复按钮：%s', async (failure) => {
  const navigation: MarketNavigation = { sessionId: id, signal: new AbortController().signal }
  const { view } = await entry({
    selectSession: async () => navigation,
    openMarket: () => { throw failure },
  }, id)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('无法打开行情：测试浏览器不可用') })
  expect(view.getByRole('button', { name: '查看行情' }).hasAttribute('disabled')).toBe(false)
})

it('等待目标会话提交时取消会立即恢复按钮，之后提交也不补开', async () => {
  const controller = new AbortController()
  const openMarket = vi.fn<MarketEntryInjected['openMarket']>()
  const { view, mounted } = await entry({
    selectSession: async () => ({ sessionId: id, signal: controller.signal }), openMarket,
  })
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(view.getByText('正在打开行情…')).toBeTruthy() })
  await act(async () => { controller.abort() })
  expect(view.getByRole('button', { name: '查看行情' }).hasAttribute('disabled')).toBe(false)
  await act(async () => { mounted.set(id) })
  expect(openMarket).not.toHaveBeenCalled()
})
