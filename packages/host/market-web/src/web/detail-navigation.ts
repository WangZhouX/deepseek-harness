/** 合约详情保持完整身份，返回地址限定为已知行情或模拟栏目。 */
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'
import type { DetailRoute } from './detail.ts'
import { parseLocation, routeUrl } from './navigation.ts'
import { parsePaperActorScope, parsePaperRoute, paperUrl } from './paper-navigation.ts'

const intervals: readonly string[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']

/**
 * 解析详情片段并限制返回路径，非法合约地址返回 null。
 * @param hash - 浏览器地址片段。
 * @returns 合约详情路由，或非详情地址的 null。
 */
export function parseDetailRoute(hash: string): DetailRoute | null {
  const [path, rawQuery] = hash.split('?')
  const match = /^#\/contract\/(usdm|coinm)\/([^/]+)$/.exec(path as string)
  if (match === null) return null
  let symbol: string
  try { symbol = decodeURIComponent(match[2] as string) } catch (_error) {
    // 地址中的百分号编码无效时，不将原字符串作为合约发送。
    return null
  }
  if (!/^[A-Z0-9_]{1,80}$/.test(symbol)) return null
  const params = new URLSearchParams(rawQuery)
  const interval = params.get('interval') ?? '15m'
  const candidate = params.get('return') ?? '#/contracts'
  const paper = parsePaperRoute(candidate)
  const returnTo = paper !== null ? paperUrl(paper, parsePaperActorScope(candidate))
    : /^#\/(contracts|gainers|losers)(?:\?|$)/.test(candidate) ? routeUrl(parseLocation(candidate)) : '#/contracts'
  return { product: match[1] as DetailRoute['product'], symbol,
    interval: (intervals.includes(interval) ? interval : '15m') as CandleInterval, returnTo }
}

/**
 * 生成合约详情链接；返回列表时保留查询状态，模拟栏目保留栏目与成员范围。
 * @param route - 合约、周期与返回栏目地址。
 * @returns 本应用详情片段。
 */
export function detailUrl(route: DetailRoute): string {
  const query = new URLSearchParams({ interval: route.interval, return: route.returnTo })
  return `#/contract/${route.product}/${encodeURIComponent(route.symbol)}?${query.toString()}`
}
