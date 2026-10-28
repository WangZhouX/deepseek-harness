/** 模拟交易栏目使用独立地址，支持直接打开、刷新与浏览器历史。 */

/** 模拟交易的独立栏目。 */
export const paperViews = ['overview', 'decisions', 'positions', 'orders', 'trades', 'ledger', 'statistics', 'risk', 'settings'] as const

/** 模拟交易栏目身份。 */
export type PaperView = typeof paperViews[number]

/** 可按负责人查看的四个记录栏目。 */
export const paperActorViews = ['decisions', 'positions', 'orders', 'trades'] as const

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
 * @param actorId - 可选负责人编号，仅应用于四个成员记录栏目。
 * @returns 浏览器 Hash 地址。
 */
export function paperUrl(view: PaperView, actorId?: string | null): string {
  return `#/paper/${view}${actorId == null || !paperActorViews.some(item => item === view) ? '' : `?actorId=${encodeURIComponent(actorId)}`}`
}

/**
 * 读取成员栏目的精确来源编号；空值、重复值和非成员栏目不建立范围。
 * @param hash - 浏览器地址片段。
 * @returns 解码后的稳定来源编号，或没有有效范围的null。
 */
export function parsePaperActorScope(hash: string): string | null {
  const view = parsePaperRoute(hash)
  if (!paperActorViews.some(item => item === view)) return null
  const query = hash.indexOf('?')
  if (query < 0) return null
  const values = new URLSearchParams(hash.slice(query + 1)).getAll('actorId')
  const value = values[0]
  return values.length === 1 && value !== undefined && value !== '' && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value) ? value : null
}
