// @vitest-environment jsdom
/** 模拟交易弹窗的可访问语义、键盘与卸载生命周期。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openPaperDialog } from '../src/web/paper-dialog.ts'

const disposers: (() => void)[] = []

afterEach(() => {
  disposers.splice(0).forEach((close) => { close() })
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function setup(html = '<input autofocus><button data-last>保存</button>'): {
  owner: HTMLElement
  trigger: HTMLButtonElement
  dialog: ReturnType<typeof openPaperDialog>
} {
  const owner = document.createElement('main')
  const trigger = document.createElement('button')
  trigger.textContent = '详情'
  owner.append(trigger)
  document.body.append(owner)
  trigger.focus()
  const dialog = openPaperDialog(owner, '<账户详情>', html)
  disposers.push(() => { dialog.close() })
  return { owner, trigger, dialog }
}

function key(target: EventTarget, value: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

describe('模拟交易弹窗', () => {
  it('标题作为文本呈现，提供dialog语义并优先聚焦可用autofocus控件', () => {
    const { dialog } = setup('<div hidden><input autofocus></div><input disabled autofocus><input autofocus data-default><button data-last>保存</button>')
    expect(dialog.element.getAttribute('role')).toBe('dialog')
    expect(dialog.element.getAttribute('aria-modal')).toBe('true')
    expect(dialog.element.getAttribute('aria-label')).toBe('<账户详情>')
    expect(dialog.element.querySelector('h2')?.textContent).toBe('<账户详情>')
    expect(dialog.element.querySelector('账户详情')).toBeNull()
    expect(document.activeElement).toBe(dialog.element.querySelector('[data-default]'))
  })

  it('没有autofocus时默认聚焦关闭按钮，关闭后回到触发器且重复关闭安全', () => {
    const { dialog, trigger } = setup('<p>详情内容</p>')
    const close = dialog.element.querySelector<HTMLButtonElement>('[data-paper-dialog-close]')!
    expect(document.activeElement).toBe(close)
    close.click()
    expect(document.activeElement).toBe(trigger)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const other = document.createElement('button')
    document.body.append(other)
    other.focus()
    dialog.close()
    key(document, 'Escape')
    expect(document.activeElement).toBe(other)
  })

  it('Tab与Shift+Tab在可见可用首尾间循环，中间控件保留默认行为', () => {
    const { dialog } = setup('<input autofocus><button data-last>保存</button><button hidden>隐藏</button><button disabled>禁用</button><input type="hidden"><button tabindex="-1">跳过</button><div inert><button>惰性</button></div><div style="display:none"><button>样式隐藏</button></div><button style="visibility:hidden">不可见</button>')
    const first = dialog.element.querySelector<HTMLButtonElement>('[data-paper-dialog-close]')!
    const last = dialog.element.querySelector<HTMLButtonElement>('[data-last]')!
    last.focus()
    expect(key(last, 'Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(key(first, 'Tab', true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
    const middle = dialog.element.querySelector('input')!
    middle.focus()
    expect(key(middle, 'Tab').defaultPrevented).toBe(false)
    expect(key(middle, 'Enter').defaultPrevented).toBe(false)
  })

  it('焦点在弹窗外时Tab进入首项，Shift+Tab进入末项', () => {
    const { dialog, trigger } = setup()
    trigger.focus()
    expect(key(document, 'Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog.element.querySelector('[data-paper-dialog-close]'))
    trigger.focus()
    expect(key(document, 'Tab', true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog.element.querySelector('[data-last]'))
  })

  it('程序聚焦不参与Tab循环的节点后仍将Tab保留在弹窗内', () => {
    const { dialog } = setup('<div tabindex="-1">状态信息</div>')
    const skipped = dialog.element.querySelector<HTMLElement>('[tabindex="-1"]')!
    skipped.focus()
    expect(key(skipped, 'Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog.element.querySelector('[data-paper-dialog-close]'))
  })

  it('内容被替换成无控件时将焦点留在dialog自身', () => {
    const { dialog } = setup()
    dialog.element.replaceChildren(document.createTextNode('等待加载'))
    expect(key(document, 'Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog.element)
    expect(key(document, 'Tab', true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog.element)
  })

  it('面板内部点击保持打开，遮罩与Escape关闭并回焦', () => {
    const { dialog, trigger } = setup()
    dialog.element.click()
    dialog.element.querySelector('input')!.click()
    expect(dialog.element.isConnected).toBe(true)
    dialog.element.parentElement!.click()
    expect(dialog.element.isConnected).toBe(false)
    expect(document.activeElement).toBe(trigger)
    const next = openPaperDialog(trigger.parentElement!, '再次打开', '')
    disposers.push(() => { next.close() })
    expect(key(document.body, 'Escape').defaultPrevented).toBe(true)
    expect(next.element.isConnected).toBe(false)
  })

  it('owner卸载后的旧句柄与键盘事件不抢新页面焦点', () => {
    const { owner, dialog } = setup()
    owner.remove()
    const newPage = document.createElement('button')
    document.body.append(newPage)
    newPage.focus()
    dialog.close()
    dialog.close()
    key(document, 'Tab')
    key(document, 'Escape')
    expect(document.activeElement).toBe(newPage)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('触发器被移走或禁用后不回焦', () => {
    const { dialog, trigger } = setup()
    document.body.append(trigger)
    const focus = vi.spyOn(trigger, 'focus')
    dialog.close()
    expect(focus).not.toHaveBeenCalled()
    const next = setup()
    next.trigger.disabled = true
    const disabledFocus = vi.spyOn(next.trigger, 'focus')
    next.dialog.close()
    expect(disabledFocus).not.toHaveBeenCalled()
  })

  it('弹窗已被owner重绘移除时不影响新内容焦点', () => {
    const { owner, dialog } = setup()
    const next = document.createElement('button')
    owner.replaceChildren(next)
    next.focus()
    key(document, 'Tab')
    expect(document.activeElement).toBe(next)
    dialog.close()
    expect(document.activeElement).toBe(next)
  })

  it('没有页面内触发控件时也可打开并关闭', () => {
    const owner = document.createElement('main')
    document.body.append(owner)
    const dialog = openPaperDialog(owner, '提示', '<input disabled autofocus>')
    disposers.push(() => { dialog.close() })
    expect(document.activeElement).toBe(dialog.element.querySelector('[data-paper-dialog-close]'))
    dialog.close()
    expect(document.activeElement).toBe(document.body)
  })
})
