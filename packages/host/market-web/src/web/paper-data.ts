/** 共享模拟账本的同源 HTTP 客户端；读取和创建均由调用方持有取消信号。 */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { paperDataText } from './locales/paper-data.ts'
import { decodePaperSnapshot } from './paper-decode.ts'
import type { PaperAccountDraft, PaperSnapshot } from './paper-types.ts'

async function checkResponse(response: Response, signal: AbortSignal): Promise<void> {
  if (response.ok) return
  let body: unknown
  try { body = await response.json() }
  catch (error) {
    // 错误正文不是 JSON 时仍报告 HTTP 状态；取消须交还页面生命周期。
    if (signal.aborted) throw error
  }
  if (body !== null && typeof body === 'object' && !Array.isArray(body) && 'error' in body
    && typeof body.error === 'string' && body.error.trim() !== '') throw new Error(body.error)
  throw new Error(`${paperDataText.requestFailed} (${response.status})`)
}
function capitalText(value: number): string {
  const source = String(value)
  const exponentIndex = source.indexOf('e')
  if (exponentIndex < 0) return source
  const mantissa = source.slice(0, exponentIndex)
  const exponent = Number(source.slice(exponentIndex + 1))
  const decimalIndex = mantissa.indexOf('.')
  const point = (decimalIndex < 0 ? mantissa.length : decimalIndex) + exponent
  const digits = mantissa.replace('.', '')
  if (point <= 0) return `0.${'0'.repeat(-point)}${digits}`
  return `${digits}${'0'.repeat(point - digits.length)}`
}

/**
 * 读取服务端当前账本，拒绝损坏的响应并保留请求取消。
 * @param signal - 当前读取请求的取消信号。
 * @returns 服务端投影转换所得的展示快照。
 */
export async function readPaperSnapshot(signal: AbortSignal): Promise<PaperSnapshot> {
  const response = await fetch('api/paper/snapshot', { cache: 'no-store', signal })
  await checkResponse(response, signal)
  let body: unknown
  try { body = await response.json() }
  catch (error) {
    if (signal.aborted) throw error
    throw new Error(paperDataText.invalidResponse)
  }
  return decodePaperSnapshot(body)
}

/**
 * 提交创建账户命令；成功后仍须另读快照，回执不提供账户资金。
 * @param draft - 已通过表单校验的账户名称、资金与结算币。
 * @param signal - 当前创建请求的取消信号。
 */
export async function createPaperAccount(draft: PaperAccountDraft, signal: AbortSignal): Promise<void> {
  const response = await fetch('api/paper/commands', { method: 'POST', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'create-account', requestId: randomUUID(),
      name: draft.name, initialCapital: capitalText(draft.initialCapital), asset: draft.asset }) })
  await checkResponse(response, signal)
}
