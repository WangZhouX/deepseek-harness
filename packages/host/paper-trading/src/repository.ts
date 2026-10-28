/** 共享模拟账本的SQLite持久化；资金状态和幂等回执在同一事务提交。 */
import { DatabaseSync } from 'node:sqlite'
import { mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { initialState } from './state.ts'
import type { EngineState } from './state.ts'
import { parsePaperReceipt, parsePaperState } from './repository-codec.ts'
import { decisionInputText, decisionOrder, PaperDecisionError, parsePaperDecisionsQuery, parseRecordPaperDecision,
  parseStoredPaperDecision, publicDecision } from './decision.ts'
import type { StoredPaperDecision } from './decision.ts'
import type { PaperActor, PaperActorId, PaperCommand, PaperDecisionReceipt, PaperDecisionsPage, PaperDecisionsQuery,
  PaperReceipt, RecordPaperDecision } from './types.ts'

/** 模拟账本专用数据库的应用标识。 */
export const PAPER_APPLICATION_ID = 0x44534850
/** 物理表结构版本；不兼容版本拒绝打开。 */
export const PAPER_SCHEMA_VERSION = 2

const decisionTable = 'CREATE TABLE paper_decisions (sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, request_id TEXT NOT NULL, symbol TEXT NOT NULL, round_id TEXT NOT NULL, input TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(actor_id, request_id)) STRICT'

/** 数据库损坏、关闭或幂等冲突的可识别诊断。 */
export class PaperRepositoryError extends Error {
  /**
   * 创建持久化诊断。
   * @param code - 稳定的错误类别。
   * @param message - 中文诊断。
   * @param options - 原始数据库或解码错误。
   */
  constructor(readonly code: 'database-invalid' | 'closed' | 'idempotency-conflict', message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PaperRepositoryError'
  }
}

/** 一个同步事务产生的完整新状态及回执。 */
export interface PaperCommit {
  state: EngineState
  receipt: PaperReceipt
}

function commandText(command: PaperCommand): string {
  // 逐字段编码使不同属性插入顺序的同一请求保持相同幂等内容。
  switch (command.operation) {
    case 'create-account': return JSON.stringify([command.operation, command.name, command.initialCapital, command.asset])
    case 'place-order': return JSON.stringify([command.operation, command.product, command.symbol, command.side,
      command.type, command.quantity, command.leverage, command.price ?? null])
    case 'close-position': return JSON.stringify([command.operation, command.positionId, command.quantity ?? null])
    case 'cancel-order': return JSON.stringify([command.operation, command.orderId])
  }
  /* v8 ignore next -- 消费端已解析闭合命令联合，此处只检查新增分支遗漏。 */
  return assertNever(command)
}

function decode<T>(text: unknown, parse: (raw: unknown) => T): T {
  try {
    if (typeof text !== 'string') throw new Error('持久化字段必须为JSON文本')
    const raw: unknown = JSON.parse(text)
    return parse(raw)
  } catch (cause) {
    throw new PaperRepositoryError('database-invalid', '模拟账本的持久化内容损坏，拒绝覆盖。', { cause })
  }
}

/** 持有一个专用SQLite连接，每个写入都重新读取事务内的最新账本。 */
export class PaperRepository {
  private closed = false

  private constructor(private readonly db: DatabaseSync) {}

  /**
   * 打开专用账本，拒绝外来数据库、不兼容版本和已损坏的状态。
   * @param path - 本地数据库路径；测试可使用:memory:。
   * @returns 已完成物理结构与状态校验的数据库句柄。
   */
  static async open(path: string): Promise<PaperRepository> {
    const actual = path === ':memory:' ? path : resolve(path)
    if (actual !== ':memory:') {
      await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
      try {
        const handle = await open(actual, 'wx', 0o600)
        await handle.close()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const db = new DatabaseSync(actual)
    try {
      const applicationId = db.prepare('PRAGMA application_id').get()?.application_id
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").all()
      if (applicationId !== 0 && applicationId !== PAPER_APPLICATION_ID) {
        throw new PaperRepositoryError('database-invalid', '指定数据库属于其他应用，拒绝写入模拟账本。')
      }
      if (applicationId === 0 && tables.length > 0) {
        throw new PaperRepositoryError('database-invalid', '指定数据库没有模拟账本标识且非空，拒绝覆盖。')
      }
      const fresh = applicationId === 0 && tables.length === 0 && version === 0
      if (!fresh && version !== 1 && version !== PAPER_SCHEMA_VERSION) {
        throw new PaperRepositoryError('database-invalid', `模拟账本数据库版本${String(version)}不受支持。`)
      }
      const expectedTables = version === 1 ? ['paper_state', 'paper_commands'] : ['paper_state', 'paper_commands', 'paper_decisions']
      if (!fresh && (tables.length !== expectedTables.length || expectedTables.some(name => !tables.some(table => table.name === name)))) {
        throw new PaperRepositoryError('database-invalid', '模拟账本数据库表缺失或包含未知表。')
      }
      const repository = new PaperRepository(db)
      // 旧账本校验必须先于迁移；验证失败时不创建日志表，也不改动原始JSON。
      if (!fresh) {
        repository.validateStructure(version === 1 ? 1 : 2)
        repository.validateLedger()
      }
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = FULL')
      if (fresh) {
        db.exec('BEGIN IMMEDIATE')
        try {
          db.exec('CREATE TABLE paper_state (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), value TEXT NOT NULL) STRICT')
          db.exec('CREATE TABLE paper_commands (actor_id TEXT NOT NULL, request_id TEXT NOT NULL, command TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(actor_id, request_id)) STRICT')
          db.exec(decisionTable)
          db.prepare('INSERT INTO paper_state(singleton, value) VALUES(1, ?)').run(JSON.stringify(initialState(Date.now())))
          db.exec(`PRAGMA application_id = ${PAPER_APPLICATION_ID}`)
          db.exec(`PRAGMA user_version = ${PAPER_SCHEMA_VERSION}`)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      if (version === 1) repository.migrateDecisions()
      repository.validateStructure(2)
      repository.validateLedger()
      const state = repository.read()
      for (const row of db.prepare('SELECT * FROM paper_decisions').all()) repository.decisionRow(row, state)
      return repository
    } catch (error) {
      db.close()
      throw error
    }
  }

  /**
   * 从数据库读取并验证最新状态。
   * @returns 独立解码的完整账本状态。
   */
  read(): EngineState {
    this.ensureOpen()
    const row = this.db.prepare('SELECT value FROM paper_state WHERE singleton = 1').get()
    if (row === undefined) throw new PaperRepositoryError('database-invalid', '模拟账本状态行缺失，拒绝创建空账户覆盖。')
    return decode(row.value, parsePaperState)
  }

  /**
   * 查找同主体请求的已提交结果，并拒绝相同请求编号的不同内容。
   * @param command - 已由消费端校验的写命令。
   * @param actorId - 可信操作主体编号。
   * @returns 标记为重放的原回执；未提交时返回undefined。
   */
  lookup(command: PaperCommand, actorId: PaperActorId): PaperReceipt | undefined {
    this.ensureOpen()
    const row = this.db.prepare('SELECT command, receipt FROM paper_commands WHERE actor_id = ? AND request_id = ?')
      .get(actorId, command.requestId)
    if (row === undefined) return undefined
    if (row.command !== commandText(command)) {
      throw new PaperRepositoryError('idempotency-conflict', '幂等请求编号已经用于不同内容。')
    }
    return { ...decode(row.receipt, parsePaperReceipt), replayed: true }
  }

  /**
   * 原子提交资金状态和幂等回执；操作函数内不得执行异步I/O。
   * @param command - 已校验命令。
   * @param actorId - 可信操作主体编号。
   * @param operation - 基于事务内最新状态计算完整提交。
   * @returns 首次提交或幂等重放回执。
   */
  execute(command: PaperCommand, actorId: PaperActorId, operation: (state: EngineState) => PaperCommit): PaperReceipt {
    return this.transaction(() => {
      const replay = this.lookup(command, actorId)
      if (replay !== undefined) return replay
      const commit = operation(this.read())
      this.writeState(commit.state)
      this.db.prepare('INSERT INTO paper_commands(actor_id, request_id, command, receipt) VALUES(?, ?, ?, ?)')
        .run(actorId, command.requestId, commandText(command), JSON.stringify(commit.receipt))
      return commit.receipt
    })
  }

  /**
   * 原子更新周期估值与挂单撮合结果。
   * @param operation - 事务内读取最新账本后执行的同步转换。
   */
  update(operation: (state: EngineState) => EngineState): void {
    this.transaction(() => { this.writeState(operation(this.read())) })
  }

  /**
   * 在独立事务内记录决策并共用可信主体幂等规则，不改动资金状态或命令回执。
   * @param input - 已验证或直接调用的完整决策请求。
   * @param actor - 消费端构造的可信操作主体。
   * @param maxRecords - 沿用服务配置的独立日志容量，达到时明确拒绝新增。
   * @param now - 服务提交时刻，Unix毫秒。
   * @returns 持久化决策与首次提交或重放标记。
   */
  recordDecision(input: RecordPaperDecision, actor: PaperActor, maxRecords: number, now: number): PaperDecisionReceipt {
    const request = parseRecordPaperDecision(input)
    return this.transaction(() => {
      const original = this.db.prepare('SELECT * FROM paper_decisions WHERE actor_id = ? AND request_id = ?').get(actor.id, request.requestId)
      const state = this.read()
      if (original !== undefined) {
        const saved = this.decisionRow(original, state)
        if (decisionInputText(saved) !== decisionInputText(request)) {
          throw new PaperRepositoryError('idempotency-conflict', '幂等请求编号已经用于不同决策内容。')
        }
        return { decision: publicDecision(saved, state.orders), replayed: true }
      }
      const count = this.db.prepare('SELECT COUNT(*) AS count, COALESCE(MAX(sequence), 0) AS last FROM paper_decisions').get()
      if (typeof count?.count !== 'number' || typeof count.last !== 'number' || !Number.isSafeInteger(count.last + 1)) {
        throw new PaperRepositoryError('database-invalid', '模拟决策日志序号损坏或已超出安全范围。')
      }
      if (count.count >= maxRecords) throw new PaperDecisionError('record-capacity', '模拟决策日志已达到记录容量，拒绝新增且保留全部历史。')
      decisionOrder(request, actor, state.orders)
      const decision = parseStoredPaperDecision({ ...request, id: `decision:${randomUUID()}`, occurredAt: now, actor })
      this.db.prepare('INSERT INTO paper_decisions(sequence, actor_id, request_id, symbol, round_id, input, value) VALUES(?, ?, ?, ?, ?, ?, ?)')
        .run(count.last + 1, actor.id, request.requestId, request.symbol, request.roundId,
          decisionInputText(request), JSON.stringify(decision))
      return { decision: publicDecision(decision, state.orders), replayed: false }
    })
  }

  /**
   * 按递减序号读取日志，新增记录不会移动下一页的锚点。
   * @param input - 有界分页、上一页游标及可组合筛选。
   * @returns 当前页与更早记录的游标。
   */
  decisions(input: PaperDecisionsQuery): PaperDecisionsPage {
    this.ensureOpen()
    const query = parsePaperDecisionsQuery(input)
    const where: string[] = []
    const values: (number | string)[] = []
    if (query.cursor !== undefined) { where.push('sequence < ?'); values.push(Number(query.cursor)) }
    if (query.symbol !== undefined) { where.push('symbol = ?'); values.push(query.symbol) }
    if (query.actorId !== undefined) { where.push('actor_id = ?'); values.push(query.actorId) }
    if (query.roundId !== undefined) { where.push('round_id = ?'); values.push(query.roundId) }
    values.push(query.limit + 1)
    const rows = this.db.prepare(`SELECT * FROM paper_decisions${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`} ORDER BY sequence DESC LIMIT ?`).all(...values)
    const state = this.read()
    const page = rows.slice(0, query.limit)
    const last = page.at(-1)
    return { records: page.map(row => publicDecision(this.decisionRow(row, state), state.orders)),
      nextCursor: rows.length > query.limit && last !== undefined ? String(last.sequence) : null }
  }

  /** 关闭数据库；重复调用不会再次释放连接。 */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private writeState(state: EngineState): void {
    this.db.prepare('UPDATE paper_state SET value = ? WHERE singleton = 1').run(JSON.stringify(state))
  }

  private validateLedger(): void {
    this.read()
    for (const row of this.db.prepare('SELECT receipt FROM paper_commands').all()) decode(row.receipt, parsePaperReceipt)
  }

  private validateStructure(version: 1 | 2): void {
    const definitions: Record<string, readonly (readonly [string, string, number, number])[]> = {
      paper_state: [['singleton', 'INTEGER', 0, 1], ['value', 'TEXT', 1, 0]],
      paper_commands: [['actor_id', 'TEXT', 1, 1], ['request_id', 'TEXT', 1, 2], ['command', 'TEXT', 1, 0], ['receipt', 'TEXT', 1, 0]],
      ...(version === 1 ? {} : { paper_decisions: [['sequence', 'INTEGER', 0, 1], ['actor_id', 'TEXT', 1, 0],
        ['request_id', 'TEXT', 1, 0], ['symbol', 'TEXT', 1, 0], ['round_id', 'TEXT', 1, 0], ['input', 'TEXT', 1, 0], ['value', 'TEXT', 1, 0]] }),
    }
    const tables = this.db.prepare('PRAGMA table_list').all()
    for (const [table, expected] of Object.entries(definitions)) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all()
      if (tables.find(value => value.name === table)?.strict !== 1 || columns.length !== expected.length
        || expected.some(([name, type, notnull, pk], index) => {
          const column = columns[index]
          return column === undefined || column.name !== name || column.type !== type || column.notnull !== notnull || column.pk !== pk
        })) {
        throw new PaperRepositoryError('database-invalid', `模拟账本数据库表${table}结构损坏。`)
      }
      if (table === 'paper_state') continue
      const indexes = this.db.prepare(`PRAGMA index_list(${table})`).all()
      const unique = indexes.some((index) => {
        if (index.unique !== 1 || index.partial !== 0 || typeof index.name !== 'string') return false
        const keys = this.db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index.name)
        return keys.length === 2 && keys[0]?.name === 'actor_id' && keys[1]?.name === 'request_id'
      })
      if (!unique) throw new PaperRepositoryError('database-invalid', `模拟账本数据库表${table}的幂等唯一约束损坏。`)
    }
  }

  private migrateDecisions(): void {
    this.transaction(() => {
      this.validateLedger()
      this.db.exec(decisionTable)
      this.db.exec(`PRAGMA user_version = ${PAPER_SCHEMA_VERSION}`)
    })
  }

  private decisionRow(row: Record<string, unknown>, state: EngineState): StoredPaperDecision {
    return decode(row.value, (raw) => {
      const value = parseStoredPaperDecision(raw)
      if (typeof row.sequence !== 'number' || !Number.isSafeInteger(row.sequence) || row.sequence < 1
        || row.actor_id !== value.actor.id || row.request_id !== value.requestId || row.symbol !== value.symbol
        || row.round_id !== value.roundId || row.input !== decisionInputText(value)) throw new Error('决策日志索引或幂等内容不匹配。')
      decisionOrder(value, value.actor, state.orders)
      return value
    })
  }

  private transaction<T>(operation: () => T): T {
    this.ensureOpen()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new PaperRepositoryError('closed', '模拟账本数据库已经关闭。')
  }
}
