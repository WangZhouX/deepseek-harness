/** 决策账本的同源只读HTTP客户端，筛选参数与游标按文本编码。 */
import { paperDecisionsText as text } from './locales/paper-decisions.ts'
import { decodePaperDecisions } from './paper-decision-decode.ts'
import type { PaperDecisionPage, PaperDecisionQuery } from './paper-decision-types.ts'

/**
 * 读取最新或较早决策页；失败与损坏数据均抛出，不解释为空记录。
 * @param query - 合约、来源和轮次的精确筛选条件。
 * @param cursor - 较早记录游标；null读取最新一页。
 * @param signal - 页面拥有的取消信号。
 * @returns 经过严格校验的真实决策记录与下一页游标。
 */
export async function readPaperDecisions(
  query: PaperDecisionQuery, cursor: string | null, signal: AbortSignal,
): Promise<PaperDecisionPage> {
  const params = new URLSearchParams({ limit: '50' })
  if (cursor !== null) params.set('cursor', cursor)
  for (const key of ['symbol', 'actorId', 'roundId'] as const) { if (query[key] !== '') params.set(key, query[key]) }
  const response = await fetch(`api/paper/decisions?${params}`, { cache: 'no-store', signal })
  let body: unknown
  try { body = await response.json() }
  catch (error) {
    if (signal.aborted) throw error
    throw new Error(response.ok ? text.invalidResponse : `${text.requestFailed} (${response.status})`)
  }
  if (!response.ok) {
    if (body !== null && typeof body === 'object' && !Array.isArray(body) && 'error' in body
      && typeof body.error === 'string' && body.error.trim() !== '') throw new Error(body.error)
    throw new Error(`${text.requestFailed} (${response.status})`)
  }
  return decodePaperDecisions(body)
}
