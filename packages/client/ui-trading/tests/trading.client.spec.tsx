// @vitest-environment jsdom
/** 通过官方客户端启动流程检查交易面板、导航与卸载。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionFollowFrame } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { MarketEntryInjected } from '../src/client/MarketEntry.tsx'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { ClientRoster, createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')) as {
  name: string
  dsh: { client: { inject: string[] } }
}
const browser = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../ui-sidebar-browser/package.json'), 'utf8')) as typeof manifest
const roster = ClientRoster.of([...webApp.rows, { name: browser.name, inject: browser.dsh.client.inject, immediately: false }, {
  name: manifest.name, inject: manifest.dsh.client.inject, immediately: false,
}]).closure([manifest.name, '@deepseek-ai/dsh-client-ui-sidebar-browser'])
const test = createClientTest({ roster }, { mount: true })

usePinnedBrowserLanguages('zh-CN')
const marketUrl = 'http://127.0.0.1:4192/markets'
beforeEach(() => {
  localStorage.clear()
  Object.assign(globalThis, { __DSH_TRADING_CONFIG__: { marketUrl } })
})
afterEach(() => {
  localStorage.clear()
  Reflect.deleteProperty(globalThis, '__DSH_TRADING_CONFIG__')
})

test('首次挂载保留聊天，侧栏可进入中文欢迎页', async ({ start }) => {
  const client = await start()
  const view = within(client.container!)
  expect(view.queryByRole('heading', { level: 1, name: '交易工作台' })).toBeNull()
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
  expect(client.ctx.slots.entries('root')).toHaveLength(1)
  expect(client.ctx.slots.entries('main').filter(entry => entry.options.key === 'trading')).toHaveLength(1)
  const navigation = view.getByRole('button', { name: '交易工作台' })
  fireEvent.click(navigation)
  await client.flush()
  expect(view.getByRole('heading', { level: 1, name: '交易工作台' })).toBeTruthy()
  expect(view.getByText('欢迎使用交易工作台')).toBeTruthy()
  expect(view.getByText('点击侧栏底部“查看行情”，在右侧浏览器查看合约分类、涨幅榜和跌幅榜，同时保留智能体对话。')).toBeTruthy()
  expect(view.getByRole('button', { name: '查看行情' })).toBeTruthy()
  expect(view.queryByRole('button', { name: /买入|卖出|下单/ })).toBeNull()
  expect({
    title: view.getByRole('heading', { level: 1 }).textContent,
    introduction: view.getByText('使用 DSH 的智能体对话与团队，在独立行情页面查看市场。').textContent,
    guidance: view.getByText('点击侧栏底部“查看行情”，在右侧浏览器查看合约分类、涨幅榜和跌幅榜，同时保留智能体对话。').textContent,
    action: view.getByRole('button', { name: '查看行情' }).textContent,
  }).toMatchSnapshot()
}, 60_000)

test('英文界面回退到中文交易文案', async ({ start }) => {
  Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true })
  const client = await start()
  const view = within(client.container!)
  expect(client.ctx.locale.getSnapshot().active).toBe('en')
  expect(view.getByRole('button', { name: '交易工作台' })).toBeTruthy()
  expect(view.getByRole('button', { name: '查看行情' })).toBeTruthy()
}, 60_000)

test('卸载移除面板、导航与词典，并清除无效面板选择', async ({ start }) => {
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '交易工作台' }))
  await client.flush()
  expect(view.getByRole('heading', { level: 1, name: '交易工作台' })).toBeTruthy()
  await client.unload(manifest.name)
  await client.flush()
  expect(client.ctx.slots.entries('main').some(entry => entry.options.key === 'trading')).toBe(false)
  expect(client.ctx.slots.entries('sidebar.panellist').some(entry => entry.options.id === 'trading')).toBe(false)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
  expect(view.queryByRole('heading', { level: 1, name: '交易工作台' })).toBeNull()
  expect(view.queryByRole('button', { name: '交易工作台' })).toBeNull()
  expect(view.queryByRole('button', { name: '查看行情' })).toBeNull()
  expect(client.ctx.locale.bind('trading')('welcome.title')).toBe('welcome.title')
}, 60_000)

test('无活跃会话时创建一次并在真实右侧浏览器打开配置的行情地址', async ({ mock, start }) => {
  const id = 'market-created' as SessionId
  mock.unary('session/list', ok({ items: [{ sessionId: 'market-unselected', updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
  mock.unary('session/create', ok({ sessionId: id }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({
      type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false },
      cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 },
    } satisfies SessionFollowFrame)
  })
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => {
    expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([expect.objectContaining({ sessionId: id, kind: 'browser' })])
    expect(client.container!.querySelector('iframe')?.getAttribute('src')).toBe(marketUrl)
  })
  expect(mock.log.calls('session/create')).toHaveLength(1)
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 60_000)

test('创建期间重复点击不增加请求，改选全局面板后取消过期打开', async ({ mock, start }) => {
  const id = 'market-superseded' as SessionId
  let finish!: (value: ReturnType<typeof ok<{ sessionId: SessionId }>>) => void
  mock.unary('session/create', () => new Promise((resolve) => { finish = resolve }))
  const client = await start()
  const view = within(client.container!)
  const button = view.getByRole('button', { name: '查看行情' })
  await act(async () => {
    fireEvent.click(button)
    fireEvent.click(button)
  })
  await vi.waitFor(() => { expect(mock.log.calls('session/create')).toHaveLength(1) })
  fireEvent.click(view.getByRole('button', { name: '交易工作台' }))
  await client.flush()
  await act(async () => { finish(ok({ sessionId: id })) })
  await client.flush()
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('trading')
  expect(view.getByRole('button', { name: '查看行情' }).hasAttribute('disabled')).toBe(false)
}, 60_000)

test('缺少网页地址时拒绝行情插件加载', async ({ start }) => {
  Reflect.deleteProperty(globalThis, '__DSH_TRADING_CONFIG__')
  await expect(start()).rejects.toThrow()
}, 60_000)

test('与 DSH 网页同源的行情地址阻止插件加载', async ({ start }) => {
  Object.assign(globalThis, { __DSH_TRADING_CONFIG__: { marketUrl: location.origin } })
  await expect(start()).rejects.toThrow(`${manifest.name}: failed`)
}, 60_000)

test('创建失败显示提示，重新点击可恢复打开行情', async ({ mock, start }) => {
  const id = 'market-retry' as SessionId
  mock.unary('session/create', { ok: false, error: { code: 'session/create-failed', message: '测试创建失败' } })
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('测试创建失败') })
  expect(view.getByRole('button', { name: '查看行情' }).hasAttribute('disabled')).toBe(false)
  mock.unary('session/create', ok({ sessionId: id }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({ type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false }, cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } } satisfies SessionFollowFrame)
  })
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(client.container!.querySelector('iframe')?.getAttribute('src')).toBe(marketUrl) })
  expect(view.queryByRole('alert')).toBeNull()
}, 60_000)

test('创建失败在入口卸载后返回时不显示过期提示', async ({ mock, start }) => {
  let reject!: (error: Error) => void
  mock.unary('session/create', () => new Promise((_resolve, fail) => { reject = fail }))
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await vi.waitFor(() => { expect(mock.log.calls('session/create')).toHaveLength(1) })
  await client.unload(manifest.name)
  await act(async () => { reject(new Error('测试迟到失败')) })
  await client.flush()
  expect(view.queryByRole('alert')).toBeNull()
}, 60_000)

test('折叠侧栏仍保留行情按钮的可访问名称', async ({ start }) => {
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '收起侧边栏' }))
  await client.flush()
  await waitFor(() => { expect(view.getByRole('button', { name: '查看行情' }).textContent).toBe('') })
}, 60_000)

test('侧栏声明卸载会取消尚未完成的创建导航', async ({ mock, start }) => {
  const id = 'market-sidebar-unloaded' as SessionId
  let finish!: (value: ReturnType<typeof ok<{ sessionId: SessionId }>>) => void
  mock.unary('session/create', () => new Promise((resolve) => { finish = resolve }))
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await vi.waitFor(() => { expect(mock.log.calls('session/create')).toHaveLength(1) })
  await client.unload('@deepseek-ai/dsh-client-ui-sidebar')
  await act(async () => { finish(ok({ sessionId: id })) })
  await client.flush()
  expect(client.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
}, 60_000)

test('侧栏重载后旧创建不再导航，新入口可以正常打开', async ({ mock, start }) => {
  const oldId = 'market-sidebar-old' as SessionId
  const newId = 'market-sidebar-new' as SessionId
  let finish!: (value: ReturnType<typeof ok<{ sessionId: SessionId }>>) => void
  mock.unary('session/create', () => new Promise((resolve) => { finish = resolve }))
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await vi.waitFor(() => { expect(mock.log.calls('session/create')).toHaveLength(1) })
  await client.reload('@deepseek-ai/dsh-client-ui-sidebar')
  await act(async () => { finish(ok({ sessionId: oldId })) })
  await client.flush()
  expect(client.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
  mock.unary('session/create', ok({ sessionId: newId }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({ type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id: newId, createdAt: 0, isSeeded: false }, cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } } satisfies SessionFollowFrame)
  })
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(client.container!.querySelector('iframe')?.getAttribute('src')).toBe(marketUrl) })
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([expect.objectContaining({ sessionId: newId, kind: 'browser' })])
}, 60_000)

test('导航撤销后迟到的打开回调也不会创建浏览器标签', async ({ mock, start }) => {
  const id = 'market-late-callback' as SessionId
  mock.unary('session/create', ok({ sessionId: id }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({ type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false }, cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } } satisfies SessionFollowFrame)
  })
  const client = await start()
  const registration = client.ctx.slots.entries('sidebar.footer.action').find(value => value.options.id === 'trading-market')
  if (registration?.inject === undefined) throw new Error('缺少行情入口注入。')
  const injected = registration.inject()
  const callbacks = {
    selectSession: injected.selectSession as MarketEntryInjected['selectSession'],
    openMarket: injected.openMarket as MarketEntryInjected['openMarket'],
  }
  const navigation = await callbacks.selectSession()
  if (navigation === undefined) throw new Error('行情会话选择被意外取消。')
  await client.flush()
  await act(async () => { client.ctx.layout.selectPanel('trading' as Parameters<typeof client.ctx.layout.selectPanel>[0]) })
  callbacks.openMarket(navigation)
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
}, 60_000)

test('卸载取消尚未完成的会话导航', async ({ mock, start }) => {
  const id = 'market-unloaded' as SessionId
  let finish!: (value: ReturnType<typeof ok<{ sessionId: SessionId }>>) => void
  mock.unary('session/create', () => new Promise((resolve) => { finish = resolve }))
  const client = await start()
  const view = within(client.container!)
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await vi.waitFor(() => { expect(mock.log.calls('session/create')).toHaveLength(1) })
  await client.unload(manifest.name)
  await act(async () => { finish(ok({ sessionId: id })) })
  await client.flush()
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
  expect(client.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
  expect(view.queryByRole('button', { name: '查看行情' })).toBeNull()
}, 60_000)

test('欢迎页遮住现有会话时复用该会话并返回聊天查看行情', async ({ mock, start }) => {
  const id = 'market-existing' as SessionId
  mock.unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({ type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false }, cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } } satisfies SessionFollowFrame)
  })
  const client = await start()
  const view = within(client.container!)
  await act(async () => { client.ctx.uiWorkspace.openSession(id) })
  await client.flush()
  fireEvent.click(view.getByRole('button', { name: '交易工作台' }))
  await client.flush()
  fireEvent.click(view.getByRole('button', { name: '查看行情' }))
  await waitFor(() => { expect(client.container!.querySelector('iframe')?.getAttribute('src')).toBe(marketUrl) })
  expect(mock.log.calls('session/create')).toHaveLength(0)
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([expect.objectContaining({ sessionId: id, kind: 'browser' })])
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 60_000)

test('已选择目标但尚未提交时改选面板会取消打开，返回目标会话也不迟到打开', async ({ mock, start }) => {
  const id = 'market-before-commit' as SessionId
  mock.unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
  mock.stream('session/follow', (_request, stream) => {
    stream.push({ type: 'snapshot', header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false }, cursor: -1, records: [], hasMore: false, projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } } satisfies SessionFollowFrame)
  })
  const client = await start()
  const view = within(client.container!)
  await act(async () => { client.ctx.uiWorkspace.openSession(id) })
  await client.flush()
  await act(async () => { client.ctx.layout.selectPanel('trading' as Parameters<typeof client.ctx.layout.selectPanel>[0]) })
  await act(async () => {
    fireEvent.click(view.getByRole('button', { name: '查看行情' }))
    expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
    client.ctx.layout.selectPanel('trading' as Parameters<typeof client.ctx.layout.selectPanel>[0])
    await Promise.resolve()
  })
  expect(view.getByRole('button', { name: '查看行情' }).hasAttribute('disabled')).toBe(false)
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
  await act(async () => { client.ctx.uiWorkspace.openSession(id) })
  await client.flush()
  expect(client.ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
}, 60_000)
