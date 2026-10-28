/** 决策账本的人用展示数据；委托金额保留服务端十进制文本。 */
import type { PaperActor, PaperDecision as LedgerDecision, PaperOrder } from '@deepseek-ai/dsh-host-paper-trading/types'

/** 决策及关联委托的完整操作来源。 */
export type PaperDecisionActor = Readonly<PaperActor>
/** 经账本核实的关联委托，状态不由决策状态推断。 */
export type PaperDecisionOrder = Readonly<PaperOrder>
/** 单轮决策记录；理由为来源自报，executed必须关联真实委托。 */
export type PaperDecision = Readonly<LedgerDecision>
/** 服务端游标页；null表示已到所查询记录的末尾。 */
export interface PaperDecisionPage {
  readonly records: readonly PaperDecision[]
  readonly nextCursor: string | null
}
/** 决策账本的精确筛选条件；空文本省略。 */
export interface PaperDecisionQuery {
  readonly symbol: string
  readonly actorId: string
  readonly roundId: string
}
