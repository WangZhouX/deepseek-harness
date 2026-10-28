/** 模拟账户草稿仅驻留当前网页模块会话；刷新后清空，不访问存储或网络。 */
import type { PaperAccountDraft, PaperSnapshot } from './paper-types.ts'

let draft: PaperAccountDraft | null = null

/** 未创建账户的展示快照；保存草稿不会生成账户资金或交易记录。 */
export const emptyPaperSnapshot: PaperSnapshot = {
  meta: null,
  account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [], statistics: null,
}

/**
 * 读取当前网页会话的配置草稿，供栏目切换后继续编辑。
 * @returns 包含当前草稿的会话快照；尚未保存或已清除时draft为null。
 */
export function getPaperSession(): { readonly draft: PaperAccountDraft | null } {
  return { draft }
}

/**
 * 保存或清除当前网页会话的草稿，不创建账户或应用交易参数。
 * @param nextDraft - 已校验的配置草稿；null清除当前草稿。
 * @returns 不返回值。
 */
export function savePaperDraft(nextDraft: PaperAccountDraft | null): void {
  draft = nextDraft
}
