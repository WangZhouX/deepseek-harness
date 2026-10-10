/** 模拟HTTP的部署来源、可信主体和本地持久化API令牌。 */
import type { IncomingHttpHeaders } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PaperActor, PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'

/** 可直接返回给HTTP调用方的认证或请求诊断。 */
export class PaperHttpError extends Error {
  /**
   * 创建不含凭证的HTTP诊断。
   * @param status - HTTP状态码。
   * @param message - 可向调用方展示的中文信息。
   * @param code - 可选的稳定业务错误码。
   */
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
    this.name = 'PaperHttpError'
  }
}

/**
 * 验证部署来源。
 * @param value - 显式配置的HTTP(S)来源。
 * @returns 不含路径或凭证的来源URL。
 */
export function parsePaperAllowedOrigin(value: string): URL {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('模拟HTTP allowedOrigin必须是不含凭证、路径、查询或片段的HTTP(S)来源。')
  }
  return url
}

/**
 * 验证请求Host及存在的Origin。
 * @param headers - Node解析后的HTTP头。
 * @param origin - 已验证的部署来源。
 */
export function checkPaperRequestOrigin(headers: IncomingHttpHeaders, origin: URL): void {
  if (headers.host?.toLowerCase() !== origin.host.toLowerCase()) throw new PaperHttpError(403, '模拟交易请求Host不受信任。')
  if (headers.origin !== undefined && headers.origin !== origin.origin) throw new PaperHttpError(403, '模拟交易请求Origin不受信任。')
}

/**
 * 从可信浏览器或Bearer认证构造操作主体。
 * @param headers - HTTP头。
 * @param origin - 部署来源。
 * @param token - 已加载的本地API令牌。
 * @param createAccount - 本次命令是否创建账户。
 * @returns 无请求自定义身份的操作主体。
 */
export function paperCommandActor(headers: IncomingHttpHeaders, origin: URL, token: string, createAccount: boolean): PaperActor {
  checkPaperRequestOrigin(headers, origin)
  if (headers.authorization === undefined && createAccount && headers.origin === origin.origin) {
    return { kind: 'human', id: brandString<PaperActorId>('browser:local'), name: '本地用户' }
  }
  const match = /^Bearer ([0-9a-f]{64,})$/i.exec(headers.authorization ?? '')
  if (match === null) throw new PaperHttpError(401, '此模拟交易操作需要有效的Bearer令牌。')
  const supplied = match[1] as string
  if (supplied.length !== token.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
    throw new PaperHttpError(401, '此模拟交易操作需要有效的Bearer令牌。')
  }
  return { kind: 'agent', id: brandString<PaperActorId>('api:local'), name: '外部API客户端' }
}

function validToken(raw: string): string {
  const token = raw.trim()
  if (!/^[0-9a-f]{64,}$/i.test(token)) throw new Error('模拟API令牌文件须包含至少64位十六进制强令牌，拒绝覆盖无效文件。')
  return token
}

/**
 * 加载或原子创建本地API令牌。
 * @param path - 显式配置的文件路径。
 * @returns 通过强度格式校验的令牌，仅用于本地认证。
 */
export async function loadPaperApiToken(path: string): Promise<string> {
  const target = resolve(path)
  try {
    return validToken(await readFile(target, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const token = randomBytes(32).toString('hex')
  try {
    await writeFile(target, `${token}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    return token
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return validToken(await readFile(target, 'utf8'))
  }
}
