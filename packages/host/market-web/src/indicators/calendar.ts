/** 网页与原生查询共用真实 UTC 日、周和月边界。 */
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'

/**
 * 求前一个来源周期的起点；周从星期一开始，月使用自然月。
 * @param time - 当前窗口首柱的 Unix 毫秒时间。
 * @param interval - 前值指标使用的日、周或月来源周期。
 * @returns 前一真实 UTC 周期的起点。
 */
export function previousPeriodStart(time: number, interval: CandleInterval): number {
  const date = new Date(time)
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  if (interval === '1M') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)
  if (interval === '1w') return midnight - ((date.getUTCDay() + 6) % 7 + 7) * 86_400_000
  return midnight - 86_400_000
}
