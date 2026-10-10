/** 模拟账本通过真实SQLite检查数据库归属、原子提交与重启恢复。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as filesystem from 'node:fs/promises'
import { brandString } from '@deepseek-ai/dsh-brand'
import { PaperRepository, PAPER_APPLICATION_ID, PAPER_SCHEMA_VERSION } from '../src/repository.ts'
import type { PaperActorId, PaperCommand, PaperReceipt, PaperRecordId, PaperRequestId } from '../src/types.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open) }
})

const actorId = brandString<PaperActorId>('human:operator')
const command: PaperCommand = {
  operation: 'create-account', requestId: brandString<PaperRequestId>('request-1'),
  name: '共享模拟账户', initialCapital: '1000', asset: 'USDT',
}
const receipt: PaperReceipt = {
  operation: command.operation, requestId: command.requestId, recordId: brandString<PaperRecordId>('account-1'),
  revision: 1, status: 'created', replayed: false,
}

const paths: string[] = []
const repositories: PaperRepository[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const repository of repositories.splice(0)) repository.close()
  for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true })
})

async function databasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-repository-'))
  paths.push(directory)
  return join(directory, 'nested', 'paper.sqlite')
}

async function open(path: string): Promise<PaperRepository> {
  const repository = await PaperRepository.open(path)
  repositories.push(repository)
  return repository
}

describe('模拟账本数据库', () => {
  it('创建父目录并以完整物理版本标记专用数据库', async () => {
    const path = await databasePath()
    const repository = await open(path)
    expect(repository.read().account).toBeNull()
    repository.close()
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('PRAGMA application_id').get()).toMatchObject({ application_id: PAPER_APPLICATION_ID })
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: PAPER_SCHEMA_VERSION })
      expect(db.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' })
    } finally {
      db.close()
    }
  })

  it('拒绝其他应用的数据库且保留原有表', async () => {
    const path = (await databasePath()).replace('nested', '.')
    const db = new DatabaseSync(path)
    db.exec('PRAGMA application_id = 7; CREATE TABLE foreign_data(value TEXT); INSERT INTO foreign_data VALUES (\'保留\')')
    db.close()
    await expect(open(path)).rejects.toThrow(/其他应用/)
    const check = new DatabaseSync(path)
    try {
      expect(check.prepare('SELECT value FROM foreign_data').get()).toEqual({ value: '保留' })
    } finally {
      check.close()
    }
  })

  it('拒绝没有应用标识的非空数据库', async () => {
    const path = (await databasePath()).replace('nested', '.')
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE unrelated(value TEXT)')
    db.close()
    await expect(open(path)).rejects.toThrow(/非空/)
  })

  it('拒绝未来物理版本', async () => {
    const path = await databasePath()
    const repository = await open(path)
    repository.close()
    const db = new DatabaseSync(path)
    db.exec('PRAGMA user_version = 999')
    db.close()
    await expect(open(path)).rejects.toThrow(/版本/)
  })

  it('关闭幂等且关闭后不读取账本', async () => {
    const repository = await open(':memory:')
    repository.close()
    repository.close()
    expect(() => repository.read()).toThrow(/关闭/)
  })

  it('同一事务保存状态与幂等回执且重启后原样读取', async () => {
    const path = await databasePath()
    const repository = await open(path)
    expect(repository.execute(command, actorId, state => ({ state: { ...state, revision: 1 }, receipt }))).toEqual(receipt)
    repository.close()
    const reopened = await open(path)
    expect(reopened.read().revision).toBe(1)
    expect(reopened.lookup(command, actorId)).toEqual({ ...receipt, replayed: true })
  })

  it('同主体同请求重放跳过写入且内容冲突拒绝', async () => {
    const repository = await open(':memory:')
    repository.execute(command, actorId, state => ({ state: { ...state, revision: 1 }, receipt }))
    expect(repository.execute({ ...command }, actorId, () => { throw new Error('不能再执行') })).toEqual({ ...receipt, replayed: true })
    expect(() => repository.lookup({ ...command, name: '冲突请求' }, actorId)).toThrow(/幂等/)
    expect(repository.lookup(command, brandString<PaperActorId>('agent:other'))).toBeUndefined()
    expect(repository.read().revision).toBe(1)
  })

  it('命令失败回滚且下一次写入仍可提交', async () => {
    const repository = await open(':memory:')
    expect(() => repository.execute(command, actorId, () => { throw new Error('拒绝交易') })).toThrow('拒绝交易')
    expect(repository.lookup(command, actorId)).toBeUndefined()
    expect(repository.read().revision).toBe(0)
    repository.update(state => ({ ...state, revision: 2 }))
    expect(repository.read().revision).toBe(2)
  })

  it('幂等回执写入失败时资金状态一起回滚', async () => {
    const path = await databasePath()
    const repository = await open(path)
    const db = new DatabaseSync(path)
    try {
      db.exec("CREATE TRIGGER reject_command BEFORE INSERT ON paper_commands BEGIN SELECT RAISE(ABORT, '拒绝回执'); END")
      expect(() => repository.execute(command, actorId, state => ({ state: { ...state, revision: 1 }, receipt }))).toThrow('拒绝回执')
      expect(repository.read().revision).toBe(0)
      expect(repository.lookup(command, actorId)).toBeUndefined()
      db.exec('DROP TRIGGER reject_command')
      expect(repository.execute(command, actorId, state => ({ state: { ...state, revision: 1 }, receipt }))).toEqual(receipt)
    } finally {
      db.close()
    }
  })

  it('并行打开的连接在事务内读取最新状态', async () => {
    const path = await databasePath()
    const first = await open(path)
    const second = await open(path)
    first.update(state => ({ ...state, revision: state.revision + 1 }))
    second.update(state => ({ ...state, revision: state.revision + 1 }))
    expect(first.read().revision).toBe(2)
  })

  it('损坏的JSON与缺失状态行不会被空账本覆盖', async () => {
    const path = await databasePath()
    const repository = await open(path)
    const db = new DatabaseSync(path)
    try {
      db.exec("UPDATE paper_state SET value = '{broken'")
      expect(() => repository.read()).toThrow(/损坏/)
      repository.close()
      await expect(open(path)).rejects.toThrow(/损坏/)
      db.exec('DELETE FROM paper_state')
      await expect(open(path)).rejects.toThrow(/缺失/)
    } finally {
      db.close()
    }
  })

  it('不同写命令的可选参数也参与幂等比较', async () => {
    const repository = await open(':memory:')
    const recordId = brandString<PaperRecordId>('record')
    const commands: PaperCommand[] = [
      { operation: 'place-order', requestId: brandString<PaperRequestId>('market'), product: 'usdm', symbol: 'BTCUSDT', side: 'long',
        type: 'market', quantity: '1', leverage: 1 },
      { operation: 'place-order', requestId: brandString<PaperRequestId>('limit'), product: 'usdm', symbol: 'BTCUSDT', side: 'long',
        type: 'limit', quantity: '1', leverage: 1, price: '99' },
      { operation: 'close-position', requestId: brandString<PaperRequestId>('close-all'), positionId: recordId },
      { operation: 'close-position', requestId: brandString<PaperRequestId>('close-part'), positionId: recordId, quantity: '0.1' },
      { operation: 'cancel-order', requestId: brandString<PaperRequestId>('cancel'), orderId: recordId },
    ]
    for (const current of commands) {
      const result: PaperReceipt = {
        ...receipt, operation: current.operation, requestId: current.requestId,
        status: current.operation === 'cancel-order' ? 'cancelled' : 'filled',
      }
      repository.execute(current, actorId, state => ({ state, receipt: result }))
      expect(repository.lookup(current, actorId)).toEqual({ ...result, replayed: true })
    }
  })

  it('拒绝专用数据库中缺失或未知的表', async () => {
    const path = await databasePath()
    const repository = await open(path)
    repository.close()
    const db = new DatabaseSync(path)
    db.exec('DROP TABLE paper_commands')
    db.close()
    await expect(open(path)).rejects.toThrow(/表缺失/)
  })

  it('物理结构被篡改为非文本字段时拒绝读取', async () => {
    const path = await databasePath()
    const repository = await open(path)
    repository.close()
    const db = new DatabaseSync(path)
    db.exec('DROP TABLE paper_state; CREATE TABLE paper_state(singleton INTEGER PRIMARY KEY, value INTEGER); INSERT INTO paper_state VALUES(1, 1)')
    db.close()
    await expect(open(path)).rejects.toThrow(/损坏/)
  })

  it('重启发现损坏的幂等回执时拒绝打开', async () => {
    const path = await databasePath()
    const repository = await open(path)
    repository.execute(command, actorId, state => ({ state: { ...state, revision: 1 }, receipt }))
    repository.close()
    const db = new DatabaseSync(path)
    db.exec("UPDATE paper_commands SET receipt = '{}'")
    db.close()
    await expect(open(path)).rejects.toThrow(/损坏/)
  })

  it('文件创建失败保留原始原因', async () => {
    const path = await databasePath()
    vi.mocked(filesystem.open).mockRejectedValueOnce(Object.assign(new Error('文件不可写'), { code: 'EACCES' }))
    await expect(open(path)).rejects.toThrow('文件不可写')
  })

  it('首次状态写入失败会回滚结构，重试可重新创建', async () => {
    const path = await databasePath()
    const original = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, 'prepare')!.value as DatabaseSync['prepare']
    const failure = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.startsWith('INSERT INTO paper_state')) throw new Error('首次写盘失败')
      return original.call(this, sql)
    })
    await expect(open(path)).rejects.toThrow('首次写盘失败')
    failure.mockRestore()
    const repository = await open(path)
    expect(repository.read().account).toBeNull()
  })
})
