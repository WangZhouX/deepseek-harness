/** 模拟交易栏目使用独立地址，支持直接打开、刷新与浏览器历史。 */

/** 首版模拟交易的八个栏目。 */
export const paperViews = ['overview', 'positions', 'orders', 'trades', 'ledger', 'statistics', 'risk', 'settings'] as const

/** 模拟交易栏目身份。 */
export type PaperView = typeof paperViews[number]

/**
 * 解析模拟交易地址；模块根地址进入账户总览，未知栏目返回 null。
 * @param hash - 浏览器地址片段，可包含查询参数。
 * @returns 当前模拟交易栏目，或非栏目地址的 null。
 */
export function parsePaperRoute(hash: string): PaperView | null {
  const path = hash.replace(/\?.*$/, '')
  if (/^#\/paper\/?$/.test(path)) return 'overview'
  return paperViews.find(view => path === paperUrl(view)) ?? null
}

/**
 * 生成可分享的模拟交易栏目地址。
 * @param view - 当前模拟交易栏目。
 * @returns 浏览器 Hash 地址。
 */
export function paperUrl(view: PaperView): string {
  return `#/paper/${view}`
}
