/** 共享模拟账本的独立HTTP消费端。 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { EngineError, PaperDecisionError, PaperRepositoryError, PaperTradingError } from '@deepseek-ai/dsh-host-paper-trading'
import type { PaperCommand, PaperDecisionsQuery, PaperRecordsQuery } from '@deepseek-ai/dsh-host-paper-trading/types'
import { projectPaperDecisionsActorNames, projectPaperRecordsActorNames, projectPaperSnapshotActorNames } from '@deepseek-ai/dsh-host-paper-trading/actor-names'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { parsePaperCommand, parsePaperDecisionsQuery, parsePaperRecordsQuery } from './paper-http-parse.ts'
import { checkPaperRequestOrigin, loadPaperApiToken, paperCommandActor, PaperHttpError, parsePaperAllowedOrigin } from './paper-http-auth.ts'

/** 模拟HTTP插件名称。 */
export const name = 'paper-http'
/** 模拟账本及正式HTTP服务。 */
export const inject = ['paperTrading', 'webServer']
/** 显式配置的本地认证与请求资源。 */
export interface Config {
  /** 唯一可信HTTP(S)来源。 */
  allowedOrigin: string
  /** 持久化API令牌文件，相对路径按进程工作目录解析。 */
  apiTokenPath: string
  /** 单次请求完整时限，单位毫秒。 */
  requestTimeoutMs: number
}
/** 三项部署参数全部必需。 */
export const Config: z<Config> = z.object({
  allowedOrigin: z.string().min(1).required(), apiTokenPath: z.string().min(1).required(),
  requestTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).required(),
})

const bodyLimit = 32768
type Route = 'snapshot' | 'records' | 'decisions' | 'commands'
const conflicts = new Set(['account-exists', 'opposite-position', 'leverage-mismatch', 'insufficient-funds', 'order-not-open',
  'record-capacity', 'position-capacity', 'order-capacity'])

function json(req: IncomingMessage, res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    ...(status === 408 || status === 413 ? { connection: 'close' } : {}) })
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body))
}

function businessError(error: unknown): PaperHttpError | undefined {
  if (error instanceof PaperHttpError) return error
  if (error instanceof EngineError) {
    const status = error.code === 'quote-unavailable' || error.code === 'quote-stale' ? 503
      : error.code === 'position-not-found' || error.code === 'order-not-found' ? 404 : conflicts.has(error.code) ? 409 : 400
    return new PaperHttpError(status, error.message, error.code)
  }
  if (error instanceof PaperRepositoryError) {
    const statuses = { 'idempotency-conflict': 409, 'database-invalid': 503, closed: 503 }
    return new PaperHttpError(statuses[error.code], error.message, error.code)
  }
  if (error instanceof PaperTradingError) {
    return new PaperHttpError({ 'invalid-query': 400, 'invalid-config': 503 }[error.code], error.message, error.code)
  }
  if (error instanceof PaperDecisionError) {
    const statuses = { 'invalid-decision': 400, 'invalid-query': 400, 'order-not-found': 404, 'order-mismatch': 409, 'record-capacity': 409 }
    return new PaperHttpError(statuses[error.code], error.message, error.code)
  }
  return undefined
}

function readBody(req: IncomingMessage, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    const cleanup = (): void => {
      req.off('data', data)
      req.off('end', end)
      signal.removeEventListener('abort', aborted)
    }
    const failed = (error: Error): void => {
      cleanup()
      req.resume()
      reject(error)
    }
    const aborted = (): void => { failed(signal.reason as Error) }
    const data = (chunk: Buffer): void => {
      bytes += chunk.length
      if (bytes > bodyLimit) failed(new PaperHttpError(413, '模拟交易JSON正文不得超过32768字节。'))
      else chunks.push(chunk)
    }
    const end = (): void => {
      cleanup()
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(value)
      } catch (_error) {
        // JSON语法错误不回传正文或解析器携带的原文。
        reject(new PaperHttpError(400, '模拟交易正文必须是有效JSON。'))
      }
    }
    signal.addEventListener('abort', aborted, { once: true })
    req.on('error', failed)
    // 请求流可能在响应关闭后才报告错误，保持监听至流实际关闭。
    req.once('close', () => { req.off('error', failed) })
    req.on('data', data)
    req.once('end', end)
  })
}

function withSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const aborted = (): void => { reject(signal.reason as Error) }
    signal.addEventListener('abort', aborted, { once: true })
    void work.then(resolve, reject).finally(() => { signal.removeEventListener('abort', aborted) })
  })
}

/**
 * 注册共享模拟账本的HTTP接口。
 * @param ctx - 已注入账本与HTTP服务的上下文。
 * @param config - 显式认证与时限配置。
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const origin = parsePaperAllowedOrigin(config.allowedOrigin)
  const token = await loadPaperApiToken(config.apiTokenPath)

  async function perform(route: Route, req: IncomingMessage, signal: AbortSignal): Promise<object> {
    // Node的服务端请求始终包含URL。
    const params = new URL(req.url as string, origin).searchParams
    if (route === 'records') {
      let query: PaperRecordsQuery
      try { query = parsePaperRecordsQuery(params) } catch (error) { throw new PaperHttpError(400, (error as Error).message) }
      const page = await ctx.paperTrading.records(query)
      return projectPaperRecordsActorNames(page, (actors, active) => ctx.paperTrading.resolveActorNames(actors, active), signal)
    }
    if (route === 'decisions') {
      let query: PaperDecisionsQuery
      try { query = parsePaperDecisionsQuery(params) } catch (error) { throw new PaperHttpError(400, (error as Error).message) }
      const page = await ctx.paperTrading.decisions(query)
      return projectPaperDecisionsActorNames(page, (actors, active) => ctx.paperTrading.resolveActorNames(actors, active), signal)
    }
    if (params.size !== 0) throw new PaperHttpError(400, '此模拟交易接口不接受查询参数。')
    if (route === 'snapshot') {
      const snapshot = await ctx.paperTrading.snapshot(signal)
      return projectPaperSnapshotActorNames(snapshot, (actors, active) => ctx.paperTrading.resolveActorNames(actors, active), signal)
    }
    if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      throw new PaperHttpError(415, '模拟交易写入须使用application/json。')
    }
    const input = await readBody(req, signal)
    let command: PaperCommand
    try { command = parsePaperCommand(input) } catch (error) { throw new PaperHttpError(400, (error as Error).message) }
    const actor = paperCommandActor(req.headers, origin, token, command.operation === 'create-account')
    return ctx.paperTrading.execute(command, actor, signal)
  }

  ctx.effect(() => {
    const lifetime = new AbortController()
    const pending = new Set<Promise<void>>()
    const unregister: (() => void)[] = []
    try {
      for (const route of ['snapshot', 'records', 'decisions', 'commands'] as const) {
        unregister.push(ctx.webServer.register({ kind: 'exact', path: `/api/paper/${route}`, async handler(req, res) {
          try { checkPaperRequestOrigin(req.headers, origin) } catch (error) {
            const diagnostic = error as PaperHttpError
            json(req, res, diagnostic.status, { error: diagnostic.message })
            return
          }
          const allow = route === 'commands' ? 'POST' : 'GET, HEAD'
          if (route === 'commands' ? req.method !== 'POST' : req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow, 'cache-control': 'no-store' })
            res.end()
            return
          }
          const disconnected = new AbortController()
          const deadline = new AbortController()
          const signal = AbortSignal.any([lifetime.signal, disconnected.signal, deadline.signal])
          const close = (): void => { if (!res.writableEnded) disconnected.abort(new Error('模拟HTTP客户端已断开。')) }
          res.once('close', close)
          const timer = setTimeout(() => { deadline.abort(new PaperHttpError(408, '模拟交易请求已超时。')) }, config.requestTimeoutMs)
          timer.unref()
          const work = perform(route, req, signal)
          const operation = (async (): Promise<void> => {
            try {
              const result = await withSignal(work, signal)
              signal.throwIfAborted()
              json(req, res, 200, result)
            } catch (error) {
              if (disconnected.signal.aborted) return
              const diagnostic = businessError(error)
              if (diagnostic === undefined) {
                ctx.logger.warn(new Error('模拟交易HTTP请求失败。'))
                json(req, res, 503, { error: '模拟交易暂时不可用，请稍后重试。' })
              } else {
                json(req, res, diagnostic.status, { error: diagnostic.message,
                  ...(diagnostic.code === undefined ? {} : { code: diagnostic.code }) })
              }
            } finally {
              clearTimeout(timer)
              await Promise.allSettled([work])
              res.off('close', close)
            }
          })()
          pending.add(operation)
          try { await operation } finally { pending.delete(operation) }
        } }))
      }
    } catch (error) {
      for (const remove of unregister) remove()
      throw error
    }
    return async () => {
      for (const remove of unregister) remove()
      lifetime.abort(new PaperHttpError(503, '模拟交易HTTP插件已卸载。'))
      await Promise.all(pending)
    }
  }, 'paper-http: 共享模拟账本接口')
}
