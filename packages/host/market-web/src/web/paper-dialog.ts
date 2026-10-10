/** 模拟交易弹窗的键盘焦点、关闭与页面卸载生命周期。 */
import { paperUiText } from './locales/paper-ui.ts'

/**
 * 在当前页面中打开弹窗；页面卸载方负责调用close释放监听。
 * @param owner - 拥有弹窗与原触发控件的页面节点。
 * @param title - 作为纯文本显示的标题。
 * @param html - 内部可信HTML；用户数据必须先进行HTML转义。
 * @returns 弹窗面板与幂等关闭方法；仅在原页面仍挂载时回焦。
 */
export function openPaperDialog(owner: HTMLElement, title: string, html: string): { readonly element: HTMLElement; close(): void } {
  const document = owner.ownerDocument
  const returnFocus = owner.querySelector<HTMLElement>(':focus')
  const backdrop = document.createElement('div')
  backdrop.className = 'paper-dialog-backdrop'
  const panel = document.createElement('section')
  panel.className = 'paper-dialog'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', title)
  panel.tabIndex = -1
  const heading = document.createElement('h2')
  heading.textContent = title
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.dataset.paperDialogClose = ''
  closeButton.textContent = paperUiText.close
  const header = document.createElement('header')
  header.append(heading, closeButton)
  const body = document.createElement('div')
  body.className = 'paper-dialog-body'
  body.innerHTML = html
  panel.append(header, body)
  backdrop.append(panel)
  owner.append(backdrop)
  let closed = false

  function focusableElements(): HTMLElement[] {
    return [...panel.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]')]
      .filter((candidate) => {
        if (candidate.tabIndex < 0 || candidate.matches(':disabled') || candidate.closest('[hidden], [inert]') !== null) return false
        for (let ancestor: HTMLElement | null = candidate; ancestor !== null; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (style.display === 'none' || style.visibility === 'hidden') return false
          if (ancestor === panel) break
        }
        return true
      })
  }

  function close(): void {
    if (closed) return
    closed = true
    const restore = owner.isConnected && backdrop.isConnected && returnFocus !== null
      && owner.contains(returnFocus) && !returnFocus.matches(':disabled')
    document.removeEventListener('keydown', handleKey)
    backdrop.removeEventListener('click', handleBackdrop)
    closeButton.removeEventListener('click', close)
    backdrop.remove()
    if (restore) returnFocus.focus()
  }

  function handleBackdrop(event: MouseEvent): void {
    if (event.target === backdrop) close()
  }

  function handleKey(event: KeyboardEvent): void {
    if (!backdrop.isConnected) { close(); return }
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.key !== 'Tab') return
    const focusable = focusableElements()
    const first = focusable[0] ?? panel
    const last = focusable[focusable.length - 1] ?? panel
    const active = document.activeElement
    if (!focusable.some(candidate => candidate === active) || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault()
      const boundary = event.shiftKey ? last : first
      boundary.focus()
    }
  }

  document.addEventListener('keydown', handleKey)
  backdrop.addEventListener('click', handleBackdrop)
  closeButton.addEventListener('click', close)
  const initial = focusableElements().find(candidate => candidate.hasAttribute('autofocus')) ?? closeButton
  initial.focus()
  return { element: panel, close }
}
