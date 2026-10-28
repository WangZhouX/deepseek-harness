/** 只读消费者的主体名称副本；不改变模型工具结果或持久化身份。 */
import type { PaperActor, PaperActorId, PaperActorNameResolver, PaperDecisionsPage, PaperRecordsPage, PaperSnapshot } from './types.ts'

function actorName(actor: PaperActor, names: ReadonlyMap<PaperActorId, string>): PaperActor {
  const name = actor.kind === 'agent' ? names.get(actor.id) : undefined
  return name === undefined ? actor : { ...actor, name }
}

function recordName<T extends { actor: PaperActor }>(record: T, names: ReadonlyMap<PaperActorId, string>): T {
  return { ...record, actor: actorName(record.actor, names) }
}

/**
 * 批量查询快照中的全部主体，替换响应副本的姓名。
 * @param snapshot - 已提交账本的公开快照。
 * @param resolve - 当前只读名称目录，一次接收全部完整主体。
 * @param signal - 本次读取的取消信号。
 * @returns 保留编号、账户名与数值字段的快照副本。
 */
export async function projectPaperSnapshotActorNames(snapshot: PaperSnapshot, resolve: PaperActorNameResolver,
  signal: AbortSignal): Promise<PaperSnapshot> {
  const actors = [...snapshot.positions.map(row => row.actor), ...snapshot.orders.map(row => row.actor),
    ...snapshot.trades.map(row => row.actor), ...snapshot.closedTrades.flatMap(row => [row.actor, row.closeActor, ...row.actors]),
    ...snapshot.risk.map(row => row.actor)]
  const names = await resolve(actors, signal)
  signal.throwIfAborted()
  return { ...snapshot, positions: snapshot.positions.map(row => recordName(row, names)),
    orders: snapshot.orders.map(row => recordName(row, names)), trades: snapshot.trades.map(row => recordName(row, names)),
    closedTrades: snapshot.closedTrades.map(row => ({ ...recordName(row, names), closeActor: actorName(row.closeActor, names),
      actors: row.actors.map(actor => actorName(actor, names)) })), risk: snapshot.risk.map(row => recordName(row, names)) }
}

/**
 * 批量查询历史页中的委托、成交或风险主体。
 * @param page - 已提交历史的一页，资金流水和权益不包含主体。
 * @param resolve - 当前只读名称目录。
 * @param signal - 本次读取的取消信号。
 * @returns 仅主体姓名更新的历史页副本，游标与revision保持原值。
 */
export async function projectPaperRecordsActorNames(page: PaperRecordsPage, resolve: PaperActorNameResolver,
  signal: AbortSignal): Promise<PaperRecordsPage> {
  const actors = page.records.flatMap(row => 'actor' in row ? [row.actor] : [])
  const names = await resolve(actors, signal)
  signal.throwIfAborted()
  return { ...page, records: page.records.map(row => 'actor' in row ? recordName(row, names) : row) }
}

/**
 * 一次查询独立决策及关联委托的主体名称。
 * @param page - 已提交决策和关联委托的当前只读结果。
 * @param resolve - 当前只读名称目录。
 * @param signal - 本次读取的取消信号。
 * @returns 主体姓名更新的副本；摘要、理由、关联编号与分页游标保持原值。
 */
export async function projectPaperDecisionsActorNames(page: PaperDecisionsPage, resolve: PaperActorNameResolver,
  signal: AbortSignal): Promise<PaperDecisionsPage> {
  const actors = page.records.flatMap(row => row.order === null ? [row.actor] : [row.actor, row.order.actor])
  const names = await resolve(actors, signal)
  signal.throwIfAborted()
  return { ...page, records: page.records.map(row => ({ ...recordName(row, names),
    order: row.order === null ? null : recordName(row.order, names) })) }
}
