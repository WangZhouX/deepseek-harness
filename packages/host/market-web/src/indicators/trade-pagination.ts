/** 聚合成交分页只以编号证明满页后同毫秒成交的连续覆盖。 */
import { brandNumber } from '@deepseek-ai/dsh-brand'
import type { MarketAggregateTrade } from '@deepseek-ai/dsh-host-market-binance'

/**
 * 计算当前成功页已经证明的覆盖终点及续读编号，不处理消费者容量限制。
 * @param trades - 当前按编号升序去重的真实响应页。
 * @param cursor - 本页使用的续读编号，时间范围首轮为 undefined。
 * @param endTime - 本页请求时间范围的终点。
 * @param targetEnd - 整个观察窗口的终点。
 * @param coveredTo - 读取本页前已经证明的覆盖终点。
 * @returns 已证明覆盖终点与后续编号；满页不会跳过页尾同毫秒成交。
 */
export function tradePageProgress(
  trades: readonly MarketAggregateTrade[], cursor: MarketAggregateTrade['id'] | undefined,
  endTime: number, targetEnd: number, coveredTo: number,
): { coveredTo: number; cursor: MarketAggregateTrade['id'] | undefined } {
  const last = trades.at(-1)
  if (last !== undefined && last.time > targetEnd || cursor !== undefined && trades.length < 1000) {
    return { coveredTo: targetEnd, cursor }
  }
  if (trades.length < 1000) return { coveredTo: endTime, cursor: undefined }
  const tail = last as MarketAggregateTrade
  return { coveredTo: Math.max(coveredTo, tail.time - 1), cursor: brandNumber<MarketAggregateTrade['id']>(tail.id + 1) }
}
