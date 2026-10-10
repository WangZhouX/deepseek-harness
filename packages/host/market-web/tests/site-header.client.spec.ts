// @vitest-environment jsdom
/** 主导航保留行情入口，并让模拟交易使用独立的原生地址导航。 */
import { describe, expect, it } from 'vitest'
import { renderSiteHeader } from '../src/web/site-header.ts'

function header(section: 'market' | 'paper'): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = renderSiteHeader(section, '<span id="test-tools">内部工具</span>')
  return root
}

describe('共用页头', () => {
  it('三个导航按数据、排行、模拟交易排列，行情筛选标记仅留给行情入口', () => {
    const root = header('market')
    const links = [...root.querySelectorAll<HTMLAnchorElement>('.top-nav a')]
    expect(links.map(link => link.textContent)).toEqual(['数据', '排行', '模拟交易'])
    expect(links.map(link => link.getAttribute('href'))).toEqual(['#/contracts', '#/gainers', '#/paper/overview'])
    expect(links.map(link => link.dataset.view)).toEqual(['contracts', 'gainers', undefined])
    expect(root.querySelector('.brand')?.getAttribute('href')).toBe('#/contracts')
    expect(root.querySelector('#test-tools')?.parentElement?.className).toBe('header-tools')
    expect(root.querySelector('[aria-current]')).toBeNull()
  })
  it('模拟交易只高亮自己的主导航，不标记行情页筛选事件', () => {
    const root = header('paper')
    const current = root.querySelectorAll<HTMLAnchorElement>('[aria-current="page"]')
    expect(current).toHaveLength(1)
    expect(current[0]?.textContent).toBe('模拟交易')
    expect(current[0]?.getAttribute('href')).toBe('#/paper/overview')
    expect(root.querySelectorAll('[data-view]')).toHaveLength(0)
  })
})
