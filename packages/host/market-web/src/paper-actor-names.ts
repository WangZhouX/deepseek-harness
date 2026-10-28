/** 将稳定Session投影中的真实名称提供给模拟账本HTTP消费端。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-host-paper-trading'
import type { PaperActor, PaperActorId } from '@deepseek-ai/dsh-host-paper-trading/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'

/** 只读主体名称目录插件。 */
export const name = 'paper-actor-names'
/** 名称目录与非激活Session投影读取接口。 */
export const inject = ['paperTrading', 'sessionController', 'sessionPersistence']

type Values = Record<string, unknown>

function object(value: unknown): value is Values {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function rosterName(values: Values, id: string, role: 'lead' | 'teammate'): string | undefined {
  const team = values.agentTeam
  if (!object(team) || !Array.isArray(team.members)) return undefined
  const matches: unknown[] = team.members.filter((row: unknown) => object(row) && row.id === id)
  if (matches.length !== 1) return undefined
  const member = matches[0]
  if (!object(member) || member.role !== role
    || (member.phase !== 'provisioning' && member.phase !== 'active' && member.phase !== 'failed')
    || (role === 'lead' && member.phase !== 'active')) return undefined
  return text(member.name)
}

async function resolve(ctx: Context, actors: readonly PaperActor[], signal: AbortSignal): Promise<ReadonlyMap<PaperActorId, string>> {
  const headers = new Map<string, Promise<SessionPersistenceSnapshot | undefined>>()
  const projections = new Map<string, Promise<Values | undefined>>()
  const names = new Map<PaperActorId, string>()

  function header(id: string): Promise<SessionPersistenceSnapshot | undefined> {
    let reading = headers.get(id)
    if (reading === undefined) {
      reading = ctx.sessionPersistence.stat(SessionId(id), { signal })
      headers.set(id, reading)
    }
    return reading
  }

  function values(id: string): Promise<Values | undefined> {
    let reading = projections.get(id)
    if (reading === undefined) {
      reading = ctx.sessionController.projections({ sessionId: SessionId(id) }, signal).then((value) => {
        signal.throwIfAborted()
        return value?.kind === 'sequenced' ? value.values : undefined
      })
      projections.set(id, reading)
    }
    return reading
  }

  await Promise.all(actors.map(async (source) => {
    if (source.kind !== 'agent') return
    const id = text(source.sessionId ?? source.agentId)
    if (id === undefined) return
    signal.throwIfAborted()
    const stored = await header(id)
    signal.throwIfAborted()
    if (stored === undefined) return
    const parent = stored.header.parentSession
    const owner = await values(parent ?? id)
    if (owner === undefined) return
    let name: string | undefined
    if (Object.hasOwn(owner, 'agentTeam')) {
      // 已有Team投影时，缺失或无效成员不能被旧标题替代。
      name = rosterName(owner, id, parent === undefined ? 'lead' : 'teammate')
    } else {
      const own = parent === undefined ? owner : await values(id)
      name = own === undefined ? undefined : text(own.title)
    }
    if (name !== undefined) names.set(source.id, name)
  }))
  signal.throwIfAborted()
  return names
}

/**
 * 注册投影名称解析器，随插件卸载移除目录贡献。
 * @param ctx - 已注入模拟账本与Session只读接口的上下文。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.paperTrading.registerActorNameResolver((actors, signal) => resolve(ctx, actors, signal)),
    'paper-actor-names: 只读名称目录')
}
