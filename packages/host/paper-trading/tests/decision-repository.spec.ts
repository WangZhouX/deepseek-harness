/** 独立决策日志的真实迁移、幂等、持久化及锚点分页。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { brandString } from '@deepseek-ai/dsh-brand'
import { PaperRepository, PAPER_APPLICATION_ID } from '../src/repository.ts'
import { initialState } from '../src/state.ts'
import type { PaperActor, PaperActorId, PaperDecisionRoundId, PaperRequestId, RecordPaperDecision } from '../src/types.ts'

const actor: PaperActor = { kind: 'agent', name: '策略甲', id: brandString<PaperActorId>('agent:one'), agentId: 'one' }
const input = (requestId: string, overrides: Partial<RecordPaperDecision> = {}): RecordPaperDecision => ({
  requestId: brandString<PaperRequestId>(requestId), roundId: brandString<PaperDecisionRoundId>('round:1'), symbol: 'BTCUSDT', action: 'hold', status: 'skipped',
  summary: '等待确认', reasoning: '盘口未确认方向，暂不新增风险。', dataAt: 1000, ...overrides,
})
const repositories: PaperRepository[] = []
const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const repository of repositories.splice(0)) repository.close()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function path(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-decisions-'))
  directories.push(directory)
  return join(directory, 'paper.sqlite')
}

async function open(file: string): Promise<PaperRepository> {
  const repository = await PaperRepository.open(file)
  repositories.push(repository)
  return repository
}

function legacy(file: string, damaged = false): { state: string; receipt: string } {
  const state = JSON.stringify(initialState(1000), null, 2)
  const receipt = damaged ? '{}' : JSON.stringify({ operation: 'create-account', requestId: 'old-request',
    recordId: 'account-1', revision: 1, status: 'created', replayed: false }, null, 2)
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA application_id = ${PAPER_APPLICATION_ID}; PRAGMA user_version = 1`)
    db.exec('CREATE TABLE paper_state (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), value TEXT NOT NULL) STRICT')
    db.exec('CREATE TABLE paper_commands (actor_id TEXT NOT NULL, request_id TEXT NOT NULL, command TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(actor_id, request_id)) STRICT')
    db.prepare('INSERT INTO paper_state VALUES(1, ?)').run(state)
    db.prepare('INSERT INTO paper_commands VALUES(?, ?, ?, ?)').run('agent:old', 'old-request', '["旧命令原文"]', receipt)
  } finally { db.close() }
  return { state, receipt }
}

describe('独立模拟决策数据库', () => {
  it('真实版本1只增表升版并逐字保留旧状态与命令', async () => {
    const file = await path()
    const original = legacy(file)
    const repository = await open(file)
    expect(repository.decisions({ limit: 20 })).toEqual({ records: [], nextCursor: null })
    const db = new DatabaseSync(file)
    try {
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 2 })
      expect(db.prepare('SELECT value FROM paper_state').get()?.value).toBe(original.state)
      expect(db.prepare('SELECT * FROM paper_commands').get()).toEqual({ actor_id: 'agent:old', request_id: 'old-request',
        command: '["旧命令原文"]', receipt: original.receipt })
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").all())
        .toHaveLength(3)
    } finally { db.close() }
  })

  it('旧状态或回执损坏时迁移不创建表也不修改版本', async () => {
    const file = await path()
    legacy(file, true)
    await expect(open(file)).rejects.toThrow(/损坏/)
    const db = new DatabaseSync(file)
    try {
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 })
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'paper_decisions'").get()).toBeUndefined()
      db.prepare('UPDATE paper_state SET value = ?').run('{}')
    } finally { db.close() }
    await expect(open(file)).rejects.toThrow(/损坏/)
  })

  it('迁移建表失败回滚版本与结构，原有账本仍可重试迁移', async () => {
    const file = await path()
    const original = legacy(file)
    const descriptor = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, 'exec')
    if (descriptor === undefined) throw new Error('测试SQLite方法缺失。')
    const exec = descriptor.value as DatabaseSync['exec']
    const failure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.startsWith('CREATE TABLE paper_decisions')) throw new Error('日志建表失败')
      exec.call(this, sql)
    })
    await expect(open(file)).rejects.toThrow('日志建表失败')
    failure.mockRestore()
    const db = new DatabaseSync(file)
    try {
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 })
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'paper_decisions'").get()).toBeUndefined()
      expect(db.prepare('SELECT value FROM paper_state').get()?.value).toBe(original.state)
      expect(db.prepare('SELECT receipt FROM paper_commands').get()?.receipt).toBe(original.receipt)
    } finally { db.close() }
    expect((await open(file)).decisions({ limit: 10 })).toEqual({ records: [], nextCursor: null })
  })

  it('独立幂等与重启不改变账户状态并拒绝同请求不同内容', async () => {
    const file = await path()
    const repository = await open(file)
    const before = repository.read()
    const first = repository.recordDecision(input('one'), actor, 10, 2000)
    expect(first).toMatchObject({ replayed: false, decision: { ...input('one'), actor, occurredAt: 2000, order: null } })
    expect(repository.recordDecision({ ...input('one') }, { ...actor, name: '重试名称' }, 10, 3000))
      .toEqual({ ...first, replayed: true })
    expect(() => repository.recordDecision(input('one', { reasoning: '新的理由' }), actor, 10, 3000)).toThrow(/幂等/)
    expect(repository.read()).toEqual(before)
    repository.close()
    const reopened = await open(file)
    expect(reopened.recordDecision(input('one'), actor, 10, 4000)).toEqual({ ...first, replayed: true })
    expect(reopened.decisions({ limit: 10 }).records).toEqual([first.decision])
  })

  it('不同主体可以使用同一请求编号，日志写入失败后事务仍可继续', async () => {
    const file = await path()
    const repository = await open(file)
    const first = repository.recordDecision(input('same'), actor, 10, 1000)
    const other = repository.recordDecision(input('same'), { ...actor, id: brandString<PaperActorId>('agent:two') }, 10, 1001)
    expect(other.replayed).toBe(false)
    expect(other.decision.id).not.toBe(first.decision.id)
    const state = repository.read()
    const db = new DatabaseSync(file)
    try {
      db.exec("CREATE TRIGGER reject_decision BEFORE INSERT ON paper_decisions BEGIN SELECT RAISE(ABORT, '拒绝决策'); END")
      expect(() => repository.recordDecision(input('failed'), actor, 10, 1002)).toThrow('拒绝决策')
      expect(repository.decisions({ limit: 10 }).records).toHaveLength(2)
      expect(repository.read()).toEqual(state)
      db.exec('DROP TRIGGER reject_decision')
    } finally { db.close() }
    expect(repository.recordDecision(input('failed'), actor, 10, 1003).replayed).toBe(false)
  })

  it('倒序游标锚定sequence，追加后下一页不重复且筛选可组合', async () => {
    const repository = await open(':memory:')
    for (let index = 1; index <= 4; index++) repository.recordDecision(input(`d${index}`), actor, 20, index)
    const first = repository.decisions({ limit: 2 })
    expect(first.records.map(record => record.requestId)).toEqual(['d4', 'd3'])
    expect(first.nextCursor).not.toBeNull()
    repository.recordDecision(input('d5'), actor, 20, 5)
    const second = repository.decisions({ limit: 2, cursor: first.nextCursor! })
    expect(second.records.map(record => record.requestId)).toEqual(['d2', 'd1'])
    expect(second.nextCursor).toBeNull()
    repository.recordDecision(input('eth', { symbol: 'ETHUSDT', roundId: brandString<PaperDecisionRoundId>('round:2') }), actor, 20, 6)
    repository.recordDecision(input('other'), { ...actor, id: brandString<PaperActorId>('agent:two') }, 20, 7)
    expect(repository.decisions({ limit: 20, actorId: actor.id, symbol: 'ETHUSDT', roundId: brandString<PaperDecisionRoundId>('round:2') }).records)
      .toMatchObject([{ requestId: 'eth' }])
  })

  it('容量满时明确拒绝新记录而原请求仍能重放', async () => {
    const repository = await open(':memory:')
    const first = repository.recordDecision(input('one'), actor, 1, 1000)
    expect(() => repository.recordDecision(input('two'), actor, 1, 1001)).toThrow(/容量/)
    expect(repository.recordDecision(input('one'), actor, 1, 1002)).toEqual({ ...first, replayed: true })
    expect(repository.decisions({ limit: 10 }).records).toHaveLength(1)
  })

  it('版本2未知表和损坏决策均拒绝重启且不清除内容', async () => {
    const file = await path()
    const repository = await open(file)
    repository.recordDecision(input('one'), actor, 10, 1000)
    repository.close()
    const db = new DatabaseSync(file)
    try {
      db.exec('CREATE TABLE unexpected(value TEXT)')
      await expect(open(file)).rejects.toThrow(/未知表/)
      db.exec('DROP TABLE unexpected')
      db.prepare('UPDATE paper_decisions SET value = ?').run('{}')
      await expect(open(file)).rejects.toThrow(/损坏/)
      expect(db.prepare('SELECT COUNT(*) AS count FROM paper_decisions').get()?.count).toBe(1)
    } finally { db.close() }
  })

  it('版本2空日志表结构损坏时在打开阶段明确拒绝', async () => {
    const file = await path()
    const repository = await open(file)
    repository.close()
    const db = new DatabaseSync(file)
    try { db.exec('DROP TABLE paper_decisions; CREATE TABLE paper_decisions(unrelated TEXT) STRICT') } finally { db.close() }
    await expect(open(file)).rejects.toMatchObject({ code: 'database-invalid' })
  })

  it('已打开日志的幂等内容损坏时拒绝重放，不能误报请求内容冲突', async () => {
    const file = await path()
    const repository = await open(file)
    repository.recordDecision(input('one'), actor, 10, 1000)
    const db = new DatabaseSync(file)
    try { db.prepare('UPDATE paper_decisions SET input = ?').run('损坏的幂等内容') } finally { db.close() }
    expect(() => repository.recordDecision(input('one'), actor, 10, 2000)).toThrow(expect.objectContaining({ code: 'database-invalid' }))
    expect(() => repository.decisions({ limit: 10 })).toThrow(expect.objectContaining({ code: 'database-invalid' }))
  })

  it.each([
    { dataAt: 8640000000000001 }, { occurredAt: -1 }, { occurredAt: 8640000000000001 }, { summary: '' }, { reasoning: '甲'.repeat(4001) },
    { symbol: 'BTCUSDT\n' }, { action: 'invalid' }, { status: 'executed' }, { orderId: 'unexpected' },
    { actor: { ...actor, kind: 'forged' } }, { actor: { ...actor, identity: 'forged' } }, { extra: true },
  ])('损坏的独立持久化字段%j在读取与重启时拒绝', async (override) => {
    const file = await path()
    const repository = await open(file)
    const { decision } = repository.recordDecision(input('one'), actor, 10, 1000)
    const { order: _order, ...stored } = decision
    const db = new DatabaseSync(file)
    try { db.prepare('UPDATE paper_decisions SET value = ?').run(JSON.stringify({ ...stored, ...override })) } finally { db.close() }
    expect(() => repository.decisions({ limit: 10 })).toThrow(/损坏/)
    repository.close()
    await expect(open(file)).rejects.toThrow(/损坏/)
  })
})
