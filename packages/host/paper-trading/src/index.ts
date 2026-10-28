/** 本地共享模拟账户服务；所有Agent与网页通过同一队列和账本执行。 */
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ExecutionQuote } from '@deepseek-ai/dsh-host-market-binance'
import { executeCommand, reconcile } from './engine.ts'
import { project, publicOrder, publicTrade } from './projection.ts'
import { PaperRepository } from './repository.ts'
import { parsePaperDecisionsQuery, parseRecordPaperDecision } from './decision.ts'
import type { EnginePolicy, PaperActor, PaperActorId, PaperActorNameResolver, PaperCommand, PaperDecisionReceipt,
  PaperDecisionsPage, PaperDecisionsQuery, PaperReceipt, PaperRecordsPage, PaperRecordsQuery, PaperSnapshot, RecordPaperDecision } from './types.ts'

export type * from './types.ts'
export { EngineError } from './engine.ts'
export { PaperRepositoryError } from './repository.ts'
export { PaperDecisionError } from './decision.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { paperTrading: PaperTrading }
}

/** 单次历史分页协议允许的最大记录数。 */
export const PAPER_RECORDS_PAGE_LIMIT = 200

/** 模拟服务部署配置；用户账户表单不承担费率或撮合规则配置。 */
export interface Config extends EnginePolicy {
  /** 共享模拟账本的本地SQLite文件。 */
  databasePath: string
  /** 统一更新持仓标记价与挂单撮合的周期。 */
  updateIntervalMs: number
  /** 快照各类最近记录的展示上限，完整记录仍可分页读取。 */
  snapshotHistoryLimit: number
}

const positiveInteger = () => z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)
const feeRate = () => z.string().pattern(/^0(?:\.\d+)?(?![\s\S])/).required()

/** 所有部署值显式指定，费率限制在0至1之间。 */
export const Config: z<Config> = z.object({
  databasePath: z.string().min(1).required(),
  updateIntervalMs: z.number().step(1).min(1).max(2_147_483_647).required(),
  quoteMaxAgeMs: positiveInteger().required(), makerFeeRate: feeRate(), takerFeeRate: feeRate(),
  maxLeverage: positiveInteger().required(), maxPositions: positiveInteger().required(),
  maxOpenOrders: positiveInteger().required(), snapshotHistoryLimit: positiveInteger().required(), maxRecords: positiveInteger().required(),
})

/** 服务自身的分页与配置拒绝。 */
export class PaperTradingError extends Error {
  /**
   * 创建可由消费者映射的服务诊断。
   * @param code - 稳定错误类别。
   * @param message - 中文诊断。
   */
  constructor(readonly code: 'invalid-query' | 'invalid-config', message: string) {
    super(message)
    this.name = 'PaperTradingError'
  }
}

/** 持有单一账本、串行交易队列和统一市场采样周期。 */
export default class PaperTrading extends Service {
  static Config = Config
  static inject = ['tradingMarket']
  private readonly lifetime = new AbortController()
  private readonly initialized: Promise<PaperRepository>
  private chain: Promise<void> = Promise.resolve()
  private updateTask: Promise<void> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly actorNameDirectory: { current?: { resolve: PaperActorNameResolver } } = {}

  constructor(ctx: Context, private readonly config: Config) {
    if (config.snapshotHistoryLimit > config.maxRecords) {
      throw new PaperTradingError('invalid-config', '快照历史上限不得超过账本容量。')
    }
    super(ctx, 'paperTrading')
    this.initialized = this.initialize()
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('模拟交易服务已卸载。'))
      // 初始化失败由Service初始化报告；卸载仍须等待其释放连接。
      const [opened] = await Promise.allSettled([this.initialized, this.chain])
      clearInterval(this.timer)
      if (opened.status === 'fulfilled') opened.value.close()
    }, 'paper-trading: 取消任务并关闭账本')
  }

  async [Service.init](): Promise<void> {
    await this.initialized
  }

  /**
   * 读取上次已提交的估值和最近记录，不另行请求上游行情。
   * @param signal - 本次读取的取消信号。
   * @returns 账户、持仓、记录及明确的报价时效和模拟规则。
   */
  async snapshot(signal: AbortSignal): Promise<PaperSnapshot> {
    const repository = await this.initialized
    this.activeSignal(signal).throwIfAborted()
    return project(repository.read(), this.config, Date.now(), this.config.snapshotHistoryLimit)
  }

  /**
   * 注册唯一只读名称目录；提供者通过ctx.effect管理返回的卸载函数。
   * @param resolver - 按可信主体编号批量返回名称的只读提供者。
   * @returns 移除本次注册的幂等卸载函数。
   */
  registerActorNameResolver(resolver: PaperActorNameResolver): () => void {
    this.lifetime.signal.throwIfAborted()
    if (this.actorNameDirectory.current !== undefined) {
      throw new PaperTradingError('invalid-config', '模拟交易名称目录只能注册一个提供者。')
    }
    const registration = { resolve: resolver }
    this.actorNameDirectory.current = registration
    return () => { if (this.actorNameDirectory.current === registration) delete this.actorNameDirectory.current }
  }

  /**
   * 读取名称目录，不读取或写入账本；未挂载目录时返回空映射。
   * @param actors - 消费端当前结果中已经认证的完整主体。
   * @param signal - 本次读取的取消信号，同时受服务卸载控制。
   * @returns 按主体编号关联的名称；未返回的编号保留存储名称。
   */
  async resolveActorNames(actors: readonly PaperActor[], signal: AbortSignal): Promise<ReadonlyMap<PaperActorId, string>> {
    const active = this.activeSignal(signal)
    active.throwIfAborted()
    const registration = this.actorNameDirectory.current
    if (registration === undefined) return new Map()
    const names = await registration.resolve(actors, active)
    active.throwIfAborted()
    return names
  }

  /**
   * 串行执行可信调用方的命令；报价在事务前读取，幂等在事务内重查。
   * @param command - 消费端已经验证的命令，不含可覆盖操作主体的字段。
   * @param actor - 消费端认证并构造的操作主体。
   * @param signal - 取消会在提交前拒绝；已提交结果通过requestId重放。
   * @returns 已持久化回执，相同主体和请求内容的重试标记为replayed。
   */
  execute(command: PaperCommand, actor: PaperActor, signal: AbortSignal): Promise<PaperReceipt> {
    const active = this.activeSignal(signal)
    return this.enqueue(async (database) => {
      active.throwIfAborted()
      const replay = database.lookup(command, actor.id)
      if (replay !== undefined) return replay
      const state = database.read()
      const symbols = new Set<string>()
      if (state.account !== null) {
        if (command.operation === 'place-order') {
          for (const position of state.positions) symbols.add(position.symbol)
          symbols.add(command.symbol)
        }
        else if (command.operation === 'close-position') {
          const position = state.positions.find(value => value.id === command.positionId)
          if (position !== undefined) symbols.add(position.symbol)
        }
      }
      const quotes = await this.quotes(symbols, active, false)
      active.throwIfAborted()
      return database.execute(command, actor.id, current => executeCommand(current, command, actor, quotes, this.config, Date.now()))
    })
  }

  /**
   * 分页读取未截断的已提交历史，游标表示当前类别中的记录偏移。
   * @param query - 记录类别、每页1至200条和上一页返回的游标。
   * @returns 完整历史中的一页及后续游标。
   */
  async records(query: PaperRecordsQuery): Promise<PaperRecordsPage> {
    const repository = await this.initialized
    this.lifetime.signal.throwIfAborted()
    if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > PAPER_RECORDS_PAGE_LIMIT) {
      throw new PaperTradingError('invalid-query', '每页记录数必须为1至200的整数。')
    }
    const offset = query.cursor === undefined ? 0 : Number(query.cursor)
    if (query.cursor !== undefined && (!/^(?:0|[1-9]\d*)(?![\s\S])/.test(query.cursor) || !Number.isSafeInteger(offset))) {
      throw new PaperTradingError('invalid-query', '历史分页游标无效。')
    }
    const state = repository.read()
    const history = state[query.kind]
    const end = Math.min(history.length, offset + query.limit)
    const records = query.kind === 'orders' ? state.orders.slice(offset, end).map(publicOrder)
      : query.kind === 'trades' ? state.trades.slice(offset, end).map(publicTrade) : history.slice(offset, end)
    return {
      kind: query.kind, records,
      nextCursor: end < history.length ? String(end) : null, revision: state.revision,
    }
  }

  /**
   * 共用交易串行队列记录决策，提交前验证关联委托，不请求行情或改变资金。
   * @param input - 含幂等编号、轮次、理由和数据时间的独立决策。
   * @param actor - 消费端认证并构造的可信操作主体。
   * @param signal - 提交前取消时不新增日志；已提交请求仍可重放。
   * @returns 持久化事实、关联委托当前状态及幂等标记。
   */
  async recordDecision(input: RecordPaperDecision, actor: PaperActor, signal: AbortSignal): Promise<PaperDecisionReceipt> {
    const request = parseRecordPaperDecision(input)
    const owner = { ...actor }
    const active = this.activeSignal(signal)
    return this.enqueue((database) => {
      active.throwIfAborted()
      return database.recordDecision(request, owner, this.config.maxRecords, Date.now())
    })
  }

  /**
   * 读取独立决策日志；sequence锚点保证并发追加不重复上一页。
   * @param input - 每页1至200条，可按合约、主体和轮次筛选。
   * @returns 倒序日志及更早记录游标。
   */
  async decisions(input: PaperDecisionsQuery): Promise<PaperDecisionsPage> {
    const query = parsePaperDecisionsQuery(input)
    const repository = await this.initialized
    this.lifetime.signal.throwIfAborted()
    return repository.decisions(query)
  }

  private async initialize(): Promise<PaperRepository> {
    const repository = await PaperRepository.open(this.config.databasePath)
    this.timer = setInterval(() => { this.requestUpdate() }, this.config.updateIntervalMs)
    this.timer.unref()
    return repository
  }

  private requestUpdate(): void {
    if (this.updateTask !== undefined || this.lifetime.signal.aborted) return
    const update = this.enqueue(async (database) => {
      const state = database.read()
      const symbols = new Set([...state.positions.map(position => position.symbol),
        ...state.orders.filter(order => order.status === 'new').map(order => order.symbol)])
      if (symbols.size === 0) return
      const quotes = await this.quotes(symbols, this.lifetime.signal, true)
      this.lifetime.signal.throwIfAborted()
      database.update(current => reconcile(current, quotes, this.config, Date.now()))
    })
    this.updateTask = update
    void update.catch((error: unknown) => {
      if (!this.lifetime.signal.aborted) this.ctx.logger.warn(error)
    }).finally(() => { this.updateTask = undefined })
  }

  private async quotes(symbols: ReadonlySet<string>, signal: AbortSignal, tolerateFailure: boolean): Promise<Map<string, ExecutionQuote>> {
    const quotes = new Map<string, ExecutionQuote>()
    const entries = [...symbols]
    const results = await Promise.allSettled(entries.map(symbol => this.ctx.tradingMarket.executionQuote({ symbol }, signal)))
    signal.throwIfAborted()
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') quotes.set(`usdm:${entries[index]}`, result.value)
      else if (!tolerateFailure) throw result.reason
      else this.ctx.logger.warn(result.reason instanceof Error ? result.reason : new Error(String(result.reason)))
    }
    return quotes
  }

  private enqueue<T>(operation: (database: PaperRepository) => T | Promise<T>): Promise<T> {
    if (this.lifetime.signal.aborted) return Promise.reject(new Error('模拟交易服务已卸载。'))
    const result = this.chain.then(async () => {
      const database = await this.initialized
      this.lifetime.signal.throwIfAborted()
      return operation(database)
    })
    this.chain = result.then(() => {}, () => {})
    return result
  }

  private activeSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([this.lifetime.signal, signal])
  }
}
