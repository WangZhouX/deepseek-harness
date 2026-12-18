/**
 * Default Agent driver over queued turns and step-boundary input. Every request
 * is derived from the session log.
 * @module dsh-agent-loop/agent
 */

/*
 * 一条消息怎样变成一次或多次模型请求？
 * 以“分析合同”为例，followup() 经 send() 把任务放入收件箱，wakeDriver() 负责唤醒驱动。
 *   kick()  管理轮次。排队的另一个独立任务“生成报告”要等下一轮（turn）。
 *   turn()  管理步骤。第 1 步由模型提出读取合同的请求，工具服务执行。第 2 步由模型根据结果回答。
 *   step()  管理请求尝试。若第 1 步的首次请求失败并获准重试，尝试编号递增，轮次和步骤编号不变。
 *
 * 读到 await 要留意等待期间的变化。用户可以补充要求或取消任务，插件也可能改变下一步的输入。
 * 要判断模型能看到什么，沿着 session.append() 写入的事件，追到 buildRequest() 里的 deriveMessages()。
 */

//---------------------------------引入依赖  import----------------------------
// import type 只给 TypeScript 提供类型。下面实际创建的 AgentModel、ToolStep 等需要运行时导入。
import type {
  Agent,
  AgentCancelCause,
  AgentEventDispatch,
  AgentOptions,
  AgentStatus,
  CancelOptions,
  ModelSelection,
  ModelSelectionProjectionState,
  InboxTarget,
  PreStepDecision,
  RequestErrorAction,
} from '@deepseek-ai/dsh-agent'
import { AgentModel, agentEvents, assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, LlmCallConfig, Message, PreparedLlmCall } from '@deepseek-ai/dsh-llm'
import {
  LlmError,
  createAssistantMessage,
  createDeveloperMessage,
  errorChain,
  markAgentLoopRequest,
} from '@deepseek-ai/dsh-llm'
import { assertNever, deepFreeze } from '@deepseek-ai/dsh-util-values'
import type { Scope } from '@deepseek-ai/dsh-scope'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { EpochHeader, RequestContext, Session, SessionId, SessionSeq, TurnEndReason, UserMessage } from '@deepseek-ai/dsh-session'
import { ToolCallRecovery } from '@deepseek-ai/dsh-session'
import { canonicalHeader, headerEquals } from '@deepseek-ai/dsh-session-store'
import { renderContextSections } from '@deepseek-ai/dsh-system-prompt'
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { ToolBatchExecutionError } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { Context } from '@deepseek-ai/cordis'
import { ReactLoopInbox, type InboxProjectionState } from './inbox.ts'
import { RuntimeContextProjection } from './runtime-context.ts'
import { AssistantStreamAttempt } from './assistant-stream.ts'
//---------------------------------引入依赖end----------------------------

//---------------------------------类型定义  会话投影、运行状态与步骤数据----------------------------
/** Projected facts consumed by this driver; registration stays with the factory. */
/**
 * 通过历史事件计算出当前状态，这个过程就可以理解为投影。
 * 这里传递的是读取当前状态的函数，所以智能体后续可以继续获得最新状态
 */
interface LoopProjections {
  /**当前模型选择，包括待定变更. */
  readonly modelSelection: () => ModelSelectionProjectionState
  /** 当前已排队和已认领的输入. */
  readonly inbox: () => InboxProjectionState
}

///// *****  这个是状态机  idle 空闲状态  running 运行状态  maintenance 维护状态
/**
 * 为什么需要设计状态机？
 * 假如用户快速连续发送三条消息。
 * 消息1：分析合同
 * 消息2：再检查付款条款
 * 消息3：最后生成报告
 * 如果每收到一条消息，就直接启动一个独立的 Agent 执行循环，那么三个循环可能同时修改同一份 Session。
 * 这会产生消息顺序混乱、重复请求、工具执行冲突等问题。
 * 状态机可以帮助程序确保同一个 Agent 的工作由一个活动中的驱动协调。
 */
type Phase =
/**
 * kind	当前阶段
 * lastTurn 记录上一次轮次的编号
 */
    | { kind: 'idle'; lastTurn: number }
  // 维护期间独占这个 Agent，但不占用新轮次。收到唤醒时只记一次，具体消息仍由收件箱保存。
  | {
    kind: 'maintenance'
    abort: AbortController
    lastTurn: number
    wakeRequested: boolean
  }
    /**
     * kind	当前阶段
     * abort	用于取消当前工作
     * turn	当前第几轮
     * step	当前第几步
     * wakeRequested	收尾时是否需要再检查唤醒请求
     */
  | { kind: 'running'; abort: AbortController; turn: number; step: number; wakeRequested: boolean }

// Extract 从所有轮次结束原因中挑出 step() 能正常返回的两种。异常和取消由外层 turn() 统一处理。
type StepEndReason = Extract<TurnEndReason, { kind: 'completed' | 'max-tokens' }>

// 用 kind 区分两种结果。turn() 排除 reject 后，TypeScript 就知道本步一定有模型、提示词和工具。
type PreparedStep =
  | { kind: 'reject' }
  | {
    kind: 'enter'
    messages: UserMessage[]
    startsRequestSeries?: true
    assembly: PromptAssembly
    selection: Readonly<ModelSelection>
    /** Entries the step declared; its tool batch and program calls execute only these. */
    toolStep: ToolStep
  }
//---------------------------------类型定义end----------------------------

//---------------------------------辅助函数  	处理请求配置与取消原因----------------------------
/** Remove adapter-derived values before plugins propose the next request config. */
function requestProposal(header: EpochHeader): LlmCallConfig {
  // 上次请求里的值可能来自适配器默认配置。换模型后应让新适配器重算，避免旧默认值被当作显式设置。
  if (header.adapterDefaults === undefined) return header.config
  const proposal = { ...header.config }
  if (header.adapterDefaults.reasoningEffort === true) delete proposal.reasoningEffort
  if (header.adapterDefaults.maxTokens === true) delete proposal.maxTokens
  return proposal
}

/**
 * Read the cause `cancel()` passed when aborting a loop-owned signal, copying
 * only the fields `turn/end` records. The live reason stays the caller's
 * object, and Node's fetch assigns a `stack` onto it that `Session.append`
 * would either log or reject as data JSON cannot hold.
 * @param signal - a turn or maintenance signal this loop owns.
 * @returns the copied cause, or undefined while the signal is still live.
 */
function abortedCancelCause(signal: AbortSignal): AgentCancelCause | undefined {
  // 传输层可能给原始 reason 加上 stack 等字段。写入 turn/end 时只复制可记录的取消原因。
  if (!signal.aborted) return undefined
  // `cancel()` is the only aborter of the signals this loop owns.
  const cause = signal.reason as AgentCancelCause
  switch (cause.kind) {
    case 'user':
    case 'parent':
    case 'disposed':
      return { kind: cause.kind }
    case 'hook':
      return { kind: 'hook', reason: cause.reason }
    /* v8 ignore next -- cancel accepts the closed AgentCancelCause union */
    default:
      return assertNever(cause)
  }
}
//---------------------------------辅助函数end----------------------------

//---------------------------------定义智能体属性----------------------------
/** Drives one session through turn and step boundaries. */
export class ReactLoopAgent implements Agent {
  readonly model: AgentModel  // 管理本 Agent 使用的模型选择 例如 provider、model、推理强度等
  readonly inbox: ReactLoopInbox  // 负责管理等待处理的消息
  private phase: Phase  // 内部状态
  private activityDone: Promise<void> = Promise.resolve()  // 用于等待当前工作结束

  /** The agent-scoped registration boundary; the lifecycle owner unwinds it after the driver exits. */
  readonly scope: Scope
  readonly ctx: Context

  /** Fused dispatcher, built once in the constructor so hot-path dispatches never allocate. */
  private readonly dispatch: AgentEventDispatch

  /** Whether this loop instance has appended its initial/resume request anchor. */
  private requestHeaderLogged = false
  /** Surface generation at attachment or the preceding built request. */
  private requestSurfaceGeneration: number
  private readonly runtimeContext: RuntimeContextProjection
  /** Process-local revision of assistant frames for this attached Session. */
  private assistantStreamRevision = 0
  private assistantAttemptCounter = 0
  /** Identities fully frozen by this loop; weak references do not retain replaced history. */
  private readonly frozenMessages = new WeakSet<Message>()
  //---------------------------------定义智能体属性end----------------------------

  //---------------------------------初始化智能体  constructor----------------------------
  constructor(
    // Cordis 的运行上下文  通过 loopCtx，Agent 能够访问其他插件提供的服务
    private loopCtx: Context,
    public readonly id: SessionId,
    public readonly options: AgentOptions,
    //  当前智能体操作的会话 所有需要记录的用户消息、模型回答、工具结果等，都通过 Session 进入日志
    public readonly session: Session,
    // 消息投影
    projections: LoopProjections,
    lastTurn: number,
    private readonly lifetimeSignal: AbortSignal,
  ) {
    // lifetimeSignal 管整个实例。每轮另有自己的取消信号，所以停止一次回答后仍能接收新任务。
    this.requestSurfaceGeneration = session.surface.contentGeneration
    this.dispatch = agentEvents(loopCtx, this)
    // 在 this.ctx 注册的监听器随这个 Agent 一起释放。loopCtx 则提供多个 Agent 共用的服务。
    this.scope = createScope(loopCtx, this)
    this.ctx = this.scope.ctx
    this.model = new AgentModel(projections.modelSelection, session, options)
    this.inbox = new ReactLoopInbox(projections.inbox, session, this.dispatch)
    this.phase = { kind: 'idle', lastTurn }
    this.runtimeContext = new RuntimeContextProjection(this.ctx, session)
  }
  //---------------------------------初始化智能体end----------------------------

  //---------------------------------状态管理  status、setPhase----------------------------
  get status(): AgentStatus {
    // 对外只报告是否在执行对话。维护时 status 也是 idle，内部仍要检查 phase 才能决定能否启动。
    return this.phase.kind === 'idle' || this.phase.kind === 'maintenance' ? 'idle' : 'running'
  }

  /** Commit a phase and publish its externally visible status transition. */
  private setPhase(next: Phase): void {
    const previousStatus = this.status
    // 先更新内部状态，再通知插件。即使监听器立刻调用 send()，它读到的也是新阶段。
    this.phase = next
    const status = this.status
    if (status !== previousStatus) {
      this.dispatch.emit('agent/status', { status })
    }
  }
  //---------------------------------状态管理end----------------------------

  //---------------------------------接收消息  send、followup、steer、inject----------------------------
  send(message: UserMessage, target: InboxTarget, wakeup: boolean): void {
    /**
       * 判断发送时当前任务是否已被取消。消息入队会通知监听器，监听器也可能立即调用 cancel()。
       * 提前保存判断结果，才能区分“取消后发来的新消息”和“这条消息入队时才发生的取消”。
       */
    const wakingAfterAbort = wakeup && this.phase.kind !== 'idle' && this.phase.abort.signal.aborted
    /**
       * next-step 供下一步读取，next-turn 供新一轮的第一步读取。
       * 如果旧任务已经取消，新收到的唤醒消息会被安排到新的一轮
       */
    const resolvedTarget = wakingAfterAbort ? 'next-turn' : target
    /**
       * 将消息放进收件箱 inbox
       * resolvedTarget	操作哪个队列
       * Infinity	从队列末尾操作
       * 0	不删除已有消息
       * [message]	插入当前消息
       *
       * 消息进入收件箱时，就已经通过 agent/inbox/spliced 事件进入了 Session 记录。
       * 但是，它还没有成为模型能够看到的聊天消息。
       */
    this.inbox.splice(resolvedTarget, Infinity, 0, [message])

    /**
       * wakeup 表示请求处理队列。已有驱动时由它接手，空闲时才需要启动。
       * 例如空闲时先 inject(合同背景)，再 followup(分析合同)，第一步会按这个顺序取到两条消息。
       */
    if (wakeup) this.wakeDriver(wakingAfterAbort)
  }

  /**
     * 新的用户任务消息
     * @param input 用户输入
     */
  followup(input: UserMessage): void {
    this.send(input, 'next-turn', true)
  }

  /**
     * 运行过程中补充要求
     * @param input 用户输入
     */
  steer(input: UserMessage): void {
    // 例如模型正在读合同，此时补充“重点看付款条款”。已经发出的请求不变，下一步才会读到补充。
    this.send(input, 'next-step', true)
  }

  /**
     * 	注入供后续使用的上下文
     * @param input 用户输入
     */
  inject(input: UserMessage): void {
    this.send(input, 'next-step', false)
  }
  //---------------------------------接收消息end----------------------------

  //---------------------------------取消任务  cancel----------------------------
  cancel(cause: AgentCancelCause, options: CancelOptions = {}): void {
    // keepInbox 只决定是否保留排队输入和已有的唤醒标记。两种情况下都会向当前活动发出取消信号。
    // abort() 发出信号后，异步工作还要收尾。需要等它退出时用 whenIdle()。
    try {
      if (!options.keepInbox) this.inbox.clear()
    } finally {
      // Queue persistence must not prevent cancellation of admitted work.
      if (this.phase.kind !== 'idle') {
        if (!options.keepInbox) this.phase.wakeRequested = false
        this.phase.abort.abort(cause)
      }
    }
  }
  //---------------------------------取消任务end----------------------------

  //---------------------------------执行维护任务  runMaintenance----------------------------
  runMaintenance<T>(job: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.phase.kind !== 'idle') throw new Error(`agent "${this.id}" already has active work`)
    // 调用者等 job 的结果或异常，whenIdle() 等 done。即使 job 失败，也要在 finally 里通知等待者。
    const done = Promise.withResolvers<void>()
    const maintenance: Phase = {
      kind: 'maintenance',
      abort: new AbortController(),
      lastTurn: this.phase.lastTurn,
      wakeRequested: false,
    }
    this.setPhase(maintenance)
    this.activityDone = done.promise
    return (async () => {
      try {
        return await job(maintenance.abort.signal)
      } finally {
        this.setPhase({ kind: 'idle', lastTurn: maintenance.lastTurn })
        const cause = abortedCancelCause(maintenance.abort.signal)
        // 等待期间可能先收到新任务又被清空。只有仍有输入且确实请求过唤醒，才补一次唤醒。
        if (cause?.kind !== 'disposed' && maintenance.wakeRequested && this.inbox.hasPending) this.wakeDriver()
        done.resolve()
      }
    })()
  }
  //---------------------------------执行维护任务end----------------------------

  //---------------------------------唤醒执行循环  wakeDriver----------------------------
  /**
   * Start one driver, or latch its wake behind maintenance or an aborted
   * activity. A wake sent while idle always opens its turn boundary, even
   * when its message was cleared; only a latched replay is suppressed when
   * the queue no longer holds the wake.
   * @param wakeAfterAbort - the {@link send} classification, captured before
   *   the inbox insertion so a reentrant cancel cannot reclassify it.
   */
  private wakeDriver(wakeAfterAbort = false): void {
    // 如果这个 Agent 实例的生命周期已经结束，就不再启动新的执行循环。
    if (this.lifetimeSignal.aborted) return
    if (this.phase.kind !== 'idle') {
      // 正常运行时，turn() 会自己再查队列。维护中或取消后收到的新任务，才需要在收尾时重新唤醒。
      // Maintenance and aborted drivers cannot deliver the wake: latch it for
      // replay at convergence. Live drivers claim queued work themselves;
      // disposal never latches, so teardown waits on no model turn.
      const reason = abortedCancelCause(this.phase.abort.signal)
      if (reason?.kind !== 'disposed' && (this.phase.kind === 'maintenance' || wakeAfterAbort)) {
        this.phase.wakeRequested = true
      }
      return
    }
    // 如果是空闲状态 那么就进行 启动
    /**
       * 1、创建等待当前工作完成的 Promise  driver
       * driver.promise  等待任务完成
       * driver.resolve  通知任务成功结束
       * driver.reject   通知任务异常结束
       */
    const driver = Promise.withResolvers<void>()
    /**
       * 2、保存等待对象
       * 后续其他代码可以通过 whenIdle() 等待 Agent 工作结束。
       */
    this.activityDone = driver.promise
    /**
       * 3、设置运行状态
       * 此时状态发生变化。 idle → running
       * step 从 0 开始，turn 沿用 lastTurn。比如恢复到第 5 轮结束时，下次成功写入 turn/start 才变成 6。
       */
    this.setPhase({
      kind: 'running',
      abort: new AbortController(),
      turn: this.phase.lastTurn,
      step: 0,
      wakeRequested: false,
    })
    /**
       * 4、调用 kick()
       * withInitiator 用来标记当前执行链由哪个 Agent 发起
       */
    this.loopCtx.agents.withInitiator(this, () => this.kick()).then(driver.resolve, driver.reject)
  }
  //---------------------------------唤醒执行循环end----------------------------

  //---------------------------------等待与错误处理  whenIdle、throwError----------------------------
  async whenIdle(): Promise<void> {
    // 维护结束时可能已经唤醒了新驱动。若 await 前后不是同一个 Promise，还得等新活动结束。
    // 空闲时收件箱仍可能有 inject() 留下的消息，它们本身不会触发唤醒。
    let activity: Promise<void>
    do {
      await (activity = this.activityDone)
    } while (activity !== this.activityDone)
  }

  /** Report one failure at its live boundary, then preserve it for driver containment. */
  private throwError(error: unknown): never {
    // agent/error 让监听器立即知道出错位置。never 表示这里会抛出异常，调用处不会继续向下执行。
    const turn = this.phase.kind === 'running' ? this.phase.turn : this.phase.lastTurn
    const step = this.phase.kind === 'running' ? this.phase.step : 0
    this.dispatch.emit('agent/error', { turn, step, error })
    throw error
  }
  //---------------------------------等待与错误处理end----------------------------

  //---------------------------------主驱动循环  kick（第一层循环，处理多个轮次）----------------------------
  private async kick(): Promise<void> {
    try {
      // 循环体为空，因为一次 await this.turn() 就完成了一轮。true 表示继续开新轮，false 表示退出。
      // 这个布尔值只回答“还有下一轮吗”。本轮成功、被拦截或失败的原因记录在 turn/end。
      while (await this.turn()) {}
    } catch (_error) {
      // Reported failures and cancellation are contained at the driver boundary.
    } finally {
      /* v8 ignore next -- kick owns a running phase until this driver boundary */
      if (this.phase.kind === 'running') {
        const { turn, wakeRequested } = this.phase
        // 先释放旧驱动占用的 running 状态，否则 wakeDriver() 看到仍在运行就会直接返回。
        this.setPhase({ kind: 'idle', lastTurn: turn })
        if (wakeRequested && this.inbox.hasPending) this.wakeDriver()
      }
    }
  }
  //---------------------------------主驱动循环end----------------------------

  //---------------------------------准备下一步  preStep----------------------------
  private async preStep(target: InboxTarget, position: { turn: number; step: number }): Promise<PreparedStep> {
    /* v8 ignore next -- private callers establish the running phase before proposing a step */
    if (this.phase.kind !== 'running') throw new Error(`agent "${this.id}": pre-step outside running phase`)
    const signal = this.phase.abort.signal
    // claim() 先取全部 next-step，只有每轮首步才再取一条 next-turn。其余独立任务继续排队。
    // 这批输入暂时归本轮持有。插件还可修改它们，模型最终读到的内容要看 step() 写入的 user/message。
    const claimed = this.inbox.claim(target, position.turn)   // 获取用户msg
    // 在等待插件之前确定本步的模型。等待中切换模型，会影响下一步，本步重试仍用这次选择。
    const selection = this.model.current()  // 选择模型
    if (selection === undefined) {
      throw new Error(`agent "${this.id}" has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection`)
    }
    // 等待插件完成授权检查。工具列表一旦固定，新增的工具就只能在下一步生效。
    await this.dispatch.serial('agent/before-tool-step', { signal })
    // 等待期间用户可能已取消本轮任务，此时应停止准备模型请求。
    signal.throwIfAborted()
    // 同一份 toolStep 既决定模型能看到哪些工具，也约束稍后 tools.execute() 能执行哪些工具。
    const toolStep = ToolStep.capture(this.loopCtx.tools, this)
    const assembly = await this.loopCtx.systemPrompt.assemble({ ...assembleContextFor(this, signal), modelSelection: selection, toolStep })
    signal.throwIfAborted()
    // waterfall 让插件通过 next() 取得下游决定，再按需改写消息，也可以直接拒绝本步。
    // 下面的回调是默认处理。插件直接返回决定时，可能根本不会执行这个回调。
    const decision = await this.dispatch.waterfall(
      'agent/pre-step', { messages: claimed, ...position, signal, modelSelection: selection },
      (): Promise<PreStepDecision> => {
        const sections = renderContextSections(assembly)
        // project() 只生成候选消息。若当前历史已保留相同的运行环境信息，就不必再提醒模型。
        const context = this.runtimeContext.project(sections)
        return Promise.resolve<PreStepDecision>({
          kind: 'enter',
          messages: context === undefined ? claimed : [...claimed, context],
        })
      },
    )
    signal.throwIfAborted()
    if (decision.kind === 'reject') return decision
    return { ...decision, assembly, selection, toolStep }
  }
  //---------------------------------准备下一步end----------------------------

  //---------------------------------执行一轮任务  turn（第二层循环，处理本轮的多个步骤）----------------------------
  /** Open one turn before claiming its first proposed step. */
  private async turn(): Promise<boolean> {
    if (this.phase.kind !== 'running') {
      this.throwError(new Error(`agent "${this.id}": turn without driver reservation`))
    }
    const phase = this.phase
    const { signal } = phase.abort
    signal.throwIfAborted()
    const turn = phase.turn + 1
    try {
      // 先记录轮次，再认领输入。因此即使插件拒绝第一步，也能从日志看到这一轮为何没有调用模型。
      this.session.append('turn/start', { turn })
    } catch (error: unknown) {
      this.throwError(error)
    }
    phase.turn = turn
    // null 表示尚不能结束，例如刚执行完读取合同的工具，还要请模型解释结果。
    // 已有结束原因时，若下一步又收到补充要求，本轮仍可继续。
    let turnEnds: TurnEndReason | null = null
    let target: InboxTarget = 'next-turn'
    try {
      while (true) {
        signal.throwIfAborted()
        const step = phase.step + 1
        // 请求模型前操作。step 是准备申请的编号，phase.step 只统计已经写入 step/start 的步骤。
        const decision = await this.preStep(target, { turn, step })
        if (decision.kind === 'reject') {
          // 拒绝会直接结束这次驱动。return 仍会执行外层 finally，写入 turn/end。
          turnEnds = { kind: 'blocked' }
          return false
        }
        // 上一步已有结论，补充输入又被插件清空，就沿用原结论。break 后还会检查下一轮的队列。
        if (turnEnds && decision.messages.length === 0) break
        // A removed waking message or an enter decision rewritten to empty
        // still owns the initial turn boundary, but it spends no model call.
        // 首步没有输入就跳过模型请求。工具执行后的第 2 步即使没有新消息，也能从历史里读到 tool/result。
        if (phase.step === 0 && decision.messages.length === 0) {
          turnEnds = { kind: 'completed' }
          return false
        }
        signal.throwIfAborted()
        // 开始一步。收件箱投影看到 step/start 就会结清这批认领，之后失败也不会自动把输入重新排队。
        this.session.append('step/start', { turn, step })
        phase.step = step
        // 用工具调用 ID 配对模型的请求与工具结果。只监听本会话、本步骤，避免混入并发会话的事件。
        const toolRecovery = new ToolCallRecovery()
        const stopRecovery = this.ctx.on('session/event', (session, event) => {
          if (session === this.session) toolRecovery.observe(event)
        })
        try {
          // max-tokens is sticky: once any step hits the ceiling, later steps
          // that complete normally must not downgrade the turn outcome.
          const stepEnd = await this.step(decision)
          // 例如第 1 步因输出达到上限而截断，第 2 步处理补充要求后正常完成，本轮仍保留截断标记。
          if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd
        } catch (error: unknown) {
          try {
            // 假如模型要求读两个文件，第二个调用中途失败且尚无结果，只为缺失项补记错误。
            // 这样后续模型请求能找到每个调用对应的结果，也不会重复执行可能已经生效的工具。
            for (const event of toolRecovery.results()) {
              this.session.append('tool/result', event.data, {
                surfaceOp: 'append',
                ...event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs },
              })
            }
          } catch (recoveryError: unknown) {
            // 同时保留步骤失败和补记结果失败这两个错误，便于定位最初的故障。
            throw new AggregateError([error, recoveryError], 'Step failed and its pending tool results could not be recorded', { cause: error })
          }
          throw error
        } finally {
          stopRecovery()
          this.session.append('step/end', { turn, step })
        }
        signal.throwIfAborted()
        // 两次检查之间有一次 await。插件可在 turn-stopping 中补充任务，用户也可能恰好发来 steer()。
        if (turnEnds && this.inbox.nextStep.length === 0) {
          await this.dispatch.serial('agent/turn-stopping', { turn, signal })
          signal.throwIfAborted()
        }
        if (turnEnds && this.inbox.nextStep.length === 0) break
        // 仍需处理工具结果或补充要求时，继续同一轮。此时排队的 followup() 要留到下一轮。
        target = 'next-step'
      }
    } catch (error: unknown) {
      // 以本轮信号区分主动取消和故障。取消原因写入日志，普通错误还会通过 agent/error 通知插件。
      // A cause is present exactly while the signal is aborted.
      const cause = abortedCancelCause(signal)
      // Every failure is structured: an `LlmError` keeps its facts, and
      // anything else flattens to `errorChain` text under the `UNKNOWN` code.
      turnEnds = cause === undefined
        ? {
          kind: 'error',
          error: error instanceof LlmError
            ? error.failure
            : { message: errorChain(error), code: 'UNKNOWN' },
        }
        : { kind: 'aborted', reason: cause }
      // Before `turn/end` settles the claim, the inbox returns it unless the queue was cleared.
      try {
        // 只有尚未开始步骤、且未被 clear() 丢弃的输入会回到 next-turn 队首，等待下次唤醒。
        // 必须在 turn/end 之前归还，因为该事件会让收件箱清除本轮认领记录。
        this.inbox.returnClaims()
      } catch (returnError: unknown) {
        // kick() contains only reported failures; the original error is in `turn/end`.
        this.throwError(returnError)
      }
      if (cause !== undefined) throw error
      this.throwError(error)
    } finally {
      try {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- every exit assigns a turn ending
        this.session.append('turn/end', { turn, reason: turnEnds! })
      } catch (error: unknown) {
        this.throwError(error)
      }
    }
    // 只有正常跳出步骤循环才会到这里。提前 return 或抛错的路径在 finally 后直接离开 turn()。
    if (!this.inbox.hasPending) return false
    // 同一个驱动可以连续处理多轮。下一轮沿用当前轮次计数，换用新的取消信号并把步骤编号归零。
    phase.abort = new AbortController()
    // A fresh controller makes a latch set on the old one stale: the live driver claims the queue itself.
    phase.wakeRequested = false
    phase.step = 0
    return true
  }
  //---------------------------------执行一轮任务end----------------------------

  //---------------------------------模型请求与工具调用  step（第三层循环，在当前步骤内重试请求）----------------------------
  private async step(decision: Extract<PreparedStep, { kind: 'enter' }>): Promise<StepEndReason | null> {
    /* v8 ignore next -- private callers establish the running phase before executing a step */
    if (this.phase.kind !== 'running') throw new Error(`agent "${this.id}": step outside running phase`)
    const { turn, step, abort: { signal } } = this.phase
    signal.throwIfAborted()

    const { assembly } = decision
    let firstAttempt = true
    // 同一步内重试。只有下方 agent/request-error 返回 retry 并且本轮未被取消，才会执行 continue。
    // 例如第 1 步请求两次才成功，日志里仍只有一对 step/start 和 step/end。
    while (true) {
      // 每次尝试都重新准备模型配置，复用 preStep() 确定的模型选择、提示词组装结果和工具集合。
      const { config, preparedCall } = await this.prepareRequest(turn, step, decision.selection, signal)
      // 等待模型适配器时，运行环境可能已变化。发送前重新计算，避免把 preStep() 时的旧信息发出去。
      const currentContext = this.loopCtx.systemPrompt.refreshContext(assembly, {
        ...assembleContextFor(this, signal), modelSelection: decision.selection,
      })
      const sections = renderContextSections(currentContext)
      const context = this.runtimeContext.project(sections)
      signal.throwIfAborted()
      const startsRequestSeries = firstAttempt && decision.startsRequestSeries === true
      let contextAdmitted = false
      // 首次尝试写入系统提示词更新。若两次尝试之间压缩了历史，重试时可能需要重建完整系统提示词。
      // A retry writes only the rebuild that an intervening compaction requires.
      for (const { message, intent } of assembly.systemUpdates(!firstAttempt)) {
        this.session.append('system/message', { turn, step, message }, intent)
      }
      if (firstAttempt) {
        // 这里才把获准的输入写入模型历史。重试会重新读取历史，重复写入就会让模型看到两遍用户问题。
        for (const message of decision.messages) {
          if (message.source.kind === 'runtime-context') {
            // 在候选消息原来的位置插入最新快照。即使有多个候选，同一次尝试最多写入一次。
            if (context !== undefined && !contextAdmitted) {
              this.session.append('user/message', context, { surfaceOp: 'append' })
              contextAdmitted = true
            }
          } else {
            this.session.append('user/message', message, { surfaceOp: 'append' })
          }
        }
      }
      // 插件可能移除了候选消息，重试也会跳过上面的循环。仍需更新时就在这里补上。
      if (context !== undefined && !contextAdmitted) {
        this.session.append('user/message', context, { surfaceOp: 'append' })
      }
      firstAttempt = false
      // 构造请求时读取此刻的完整有效历史，其中也包括上一步写入的工具结果。
      const request = this.buildRequest(config, preparedCall, assembly.tools, { turn, step }, startsRequestSeries, signal)
      // 同一步重试会创建新的 live。attemptId 区分哪次尝试，revision 给同一实例发出的所有帧排序。
      const live = new AssistantStreamAttempt(
        this.session.id,
        ++this.assistantAttemptCounter,
        () => ++this.assistantStreamRevision,
        turn,
        step,
        (frame) => { this.dispatch.emit('agent/assistant-stream', { frame }) },
      )
      let started = false
      try {
        // 优先使用准备阶段绑定的适配器。没有 preparedCall 时，仍允许 llm.stream 的中间件响应请求。
        const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)
        signal.throwIfAborted()
        live.start()
        started = true
        // for await 逐块读取回复。push() 同时拼装消息、累计可回放的流记录，并向界面发布实时片段。
        // 收到一段工具参数时还不能执行工具，要等流结束后从完整消息中提取调用。
        for await (const chunk of stream) {
          signal.throwIfAborted()
          live.push(chunk)
        }
        signal.throwIfAborted()
      } catch (error: unknown) {
        // 这里处理直接抛出的异常。尚未发出 start 时，没有需要配对的结束帧。
        if (!started) throw error
        try {
          if (signal.aborted) {
            // 用户中途停止时只保留已有的非空文本和推理内容。尚未执行的工具调用会被过滤掉。
            const content = live.interruptedBlocks()
            if (content.length > 0) {
              live.settle('assistant/message', () => this.session.append('assistant/message', {
                turn,
                step,
                message: createAssistantMessage({
                  content,
                  source: {
                    provider: request.provider,
                    model: request.model,
                    ...live.replayState === undefined ? {} : { replayState: live.replayState },
                  },
                }),
                interrupted: true,
                ...live.usage === undefined ? {} : { usage: live.usage },
                stream: live.stream,
              }, { surfaceOp: 'append' }).seq)
            } else {
              // 如果还没产生可保留内容，只记本次尝试。assistant/attempt 可供回放，不进入模型对话历史。
              live.settle(
                'assistant/attempt',
                () => this.session.append('assistant/attempt', { turn, step, stream: live.stream }).seq,
              )
            }
          } else {
            live.settle(
              'assistant/attempt',
              () => this.session.append('assistant/attempt', { turn, step, stream: live.stream }).seq,
            )
          }
        } catch (settlementError: unknown) {
          throw new AggregateError(
            [error, settlementError],
            'Assistant stream failed and its durable settlement was rejected',
            { cause: error },
          )
        }
        throw error
      }
      try {
        const finish = live.finish
        // 流也可能正常迭代完，却在 finish 中报告失败。这条路径才会询问插件是否重试。
        if (finish.kind === 'error' || finish.kind === 'aborted') {
          live.settle(
            'assistant/attempt',
            () => this.session.append('assistant/attempt', { turn, step, stream: live.stream }).seq,
          )
          const action = await this.dispatch.waterfall(
            'agent/request-error', {
              turn,
              step,
              provider: request.provider,
              failure: finish.failure,
              retryPolicy: preparedCall?.retryPolicy,
              signal,
            },
            () => Promise.resolve<RequestErrorAction>(undefined),
          )
          // 等待重试策略期间也能取消。即使插件刚给出 retry，用户的取消仍会阻止下一次请求。
          signal.throwIfAborted()
          if (action?.kind !== 'retry') {
            throw LlmError.fromFailure(finish.failure)
          }
          continue
        }

        // 把同一次请求的文本、推理和工具调用组装为一条回复，并保留适配器需要的回放信息。
        const message = createAssistantMessage({
          content: live.blocks(),
          source: {
            provider: request.provider,
            model: request.model,
            ...live.replayState !== undefined ? { replayState: live.replayState } : {},
          },
        })
        // settle() 先写日志，再把事件序号随结束帧发给界面，便于把实时输出和历史消息对应起来。
        live.settle(
          'assistant/message',
          () => this.session.append('assistant/message', {
            turn,
            step,
            message,
            ...live.usage === undefined ? {} : { usage: live.usage },
            stream: live.stream,
          }, { surfaceOp: 'append' }).seq,
        )
        // 达到输出上限时保留已经生成的回复，并在执行工具之前返回。
        if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }

        const toolCalls = message.content.filter(block => block.type === 'tool-call')
        if (toolCalls.length === 0) return { kind: 'completed' }
        const maxParallelToolCalls = this.loopCtx.agentLoop.config.maxParallelToolCalls.get()
        try {
          // 一条回复可要求读取多份合同。整批交给工具服务，它负责并发限制、执行和记录工具结果。
          const result = await this.loopCtx.tools.execute({
            calls: toolCalls, signal, agent: this, log: { turn, step },
            maxParallelToolCalls, toolStep: decision.toolStep,
          })
          // tool/result 已在会话历史中。工具另外提供的上下文进入 next-step，下一步由 preStep() 认领。
          for (const context of result.additionalContexts) {
            this.inbox.splice('next-step', this.inbox.nextStep.length, 0, [context])
          }
          // 工具明确要求结束时返回 completed。通常读完合同还要让模型总结，返回 null 让 turn() 开下一步。
          // 这里的 return 离开 step()，和上面留在同一步里重试的 continue 有不同效果。
          return result.concluded ? { kind: 'completed' } : null
        } catch (error: unknown) {
          if (!(error instanceof ToolBatchExecutionError)) throw error
          // 批次失败前，部分工具可能已完成。先保留它们产生的附加上下文，再把原始异常交给 turn()。
          for (const context of error.partial.additionalContexts) {
            this.inbox.splice('next-step', this.inbox.nextStep.length, 0, [context])
          }
          throw error.cause
        }
      } catch (error: unknown) {
        // 组装失败时可能还没有结束帧。只给尚未结束的流发送 abandoned，避免同一次尝试结束两次。
        if (!live.ended) live.abandon()
        throw error
      }
    }
  }
  //---------------------------------模型请求与工具调用end----------------------------

  //---------------------------------准备请求配置  prepareRequest----------------------------
  /** Resolve request config for the step's selection and bind its adapter before admitting model-visible input. */
  private async prepareRequest(
    turn: number,
    step: number,
    selection: Readonly<ModelSelection>,
    signal: AbortSignal,
  ): Promise<{ config: LlmCallConfig; preparedCall?: PreparedLlmCall }> {
    const { session } = this

    // A loop instance seeds output controls from its options until it logs its
    // own header; later steps re-resolve marked defaults.
    const maxTokens = this.options.maxTokens
    const persisted: Partial<LlmCallConfig> = this.requestHeaderLogged
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the instance logged the header it now folds
      ? requestProposal(session.requestHeader()!)
      : maxTokens === undefined ? {} : { maxTokens }
    // 例如上次指定了推理强度，这次选择让适配器决定。先剔除旧值，避免新选择省略该字段时意外沿用。
    const { provider: _provider, model: _model, reasoningEffort: _effort, ...controls } = persisted
    // 复制后再深度冻结，插件能基于它提出新配置，同时不会改动原有配置对象。
    const seedConfig = deepFreeze(structuredClone({ ...controls, ...selection }))
    const proposedConfig = await this.dispatch.waterfall(
      'agent/request', { turn, step, signal },
      () => Promise.resolve(seedConfig),
    )
    signal.throwIfAborted()
    // 提示词已经按 selection 组装。这里允许插件调整其他请求参数，切换模型或推理强度须在准备步骤前完成。
    if (proposedConfig.provider !== selection.provider || proposedConfig.model !== selection.model) {
      throw new Error(`agent "${this.id}": agent/request proposed "${proposedConfig.provider}/${proposedConfig.model}" after step preparation fixed "${selection.provider}/${selection.model}"; use agent.model.select() before step preparation`)
    }
    if (proposedConfig.reasoningEffort !== selection.reasoningEffort) {
      throw new Error(`agent "${this.id}": agent/request proposed reasoning effort "${proposedConfig.reasoningEffort ?? 'adapter default'}" after step preparation fixed "${selection.reasoningEffort ?? 'adapter default'}"; use agent.model.select() before step preparation`)
    }
    let config: LlmCallConfig
    let preparedCall: PreparedLlmCall | undefined
    try {
      // prepareCall() 确定最终参数并绑定适配器。真正发送请求要等 step() 写入消息并调用 stream()。
      preparedCall = await this.loopCtx.llm.prepareCall(proposedConfig, signal)
      config = preparedCall.config
    } catch (error: unknown) {
      // Middleware may serve an unregistered route; terminal dispatch still requires an adapter.
      // 只有缺少适配器时才留给流中间件处理。如果中间件也没有接手，请求仍会失败。
      if (!(error instanceof LlmError) || error.code !== 'NO_ADAPTER') throw error
      config = proposedConfig
    }
    signal.throwIfAborted()
    return { config, ...preparedCall === undefined ? {} : { preparedCall } }
  }
  //---------------------------------准备请求配置end----------------------------

  //---------------------------------构造最终模型请求  buildRequest----------------------------
  /** Log the resolved envelope and derive a frozen request from the admitted surface. */
  private buildRequest(
    config: LlmCallConfig,
    preparedCall: PreparedLlmCall | undefined,
    tools: GenerateOptions['tools'] & object,
    position: { turn: number; step: number },
    startsRequestSeries: boolean,
    signal: AbortSignal,
  ): GenerateOptions {
    const { session } = this
    // 请求头记录最终配置、默认值来源和工具声明。系统提示词与对话内容由后面的消息历史提供。
    const surfaceGeneration = session.surface.contentGeneration
    const header = canonicalHeader({
      config,
      ...preparedCall === undefined ? {} : { adapterDefaults: preparedCall.adapterDefaults },
      ...tools.length > 0 ? { tools } : {},
    })
    const baseline = this.session.requestHeader()
    // 普通追加消息可沿用同一请求序列。压缩等操作替换了模型可见的历史后，即使配置没变也要标记新序列。
    const startsSeries = startsRequestSeries
      || this.requestSurfaceGeneration !== surfaceGeneration
    let headerSeq: SessionSeq | undefined
    // requestHeaderLogged 属于当前实例，baseline 来自会话日志。恢复旧会话时可能前者为假、后者已有值。
    // 首次写头区分 initial 和 resume。之后配置或工具变化记 change，仅切换序列记 series，其余沿用旧头。
    if (!this.requestHeaderLogged) {
      // Compaction during the first resumed pre-step must still mark a new series.
      headerSeq = this.session.append('request/header', {
        header,
        reason: baseline === undefined ? 'initial' : 'resume',
        ...startsSeries ? { startsSeries: true } : {},
      }).seq
      this.requestHeaderLogged = true
    } else if (baseline === undefined || !headerEquals(baseline, header)) {
      headerSeq = this.session.append('request/header', {
        header,
        reason: 'change',
        ...startsSeries ? { startsSeries: true } : {},
      }).seq
    } else if (startsSeries) {
      this.session.append('request/header', { header, reason: 'series' })
    }
    if (baseline !== undefined && headerSeq !== undefined) {
      // 按名称比较工具集合。新增或移除的工具会通过 developer/message 告知模型。
      // 同名工具只改参数定义时，请求头可能变化，但这里不会把它当作新增工具。
      const previousNames = new Set(baseline.tools?.map(tool => tool.name))
      const currentNames = new Set(tools.map(tool => tool.name))
      const additions = tools.filter(tool => !previousNames.has(tool.name))
        .map(tool => ({ type: 'tool-addition' as const, toolName: tool.name }))
      const removals = (baseline.tools ?? []).filter(tool => !currentNames.has(tool.name))
        .map(tool => ({ type: 'tool-removal' as const, toolName: tool.name }))
      if (additions.length > 0 || removals.length > 0) {
        session.append('developer/message', {
          ...position,
          message: createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [...additions, ...removals] }),
          ...additions.length > 0 ? { headerSeq } : {},
        }, { surfaceOp: 'append' })
      }
    }
    this.requestSurfaceGeneration = surfaceGeneration

    // request/context 单独记录模型、上下文窗口和系统提示词更新方式，只有这些信息变化时才追加。
    // 它供会话读取请求环境，与写进 user/message、让模型看到的 runtime-context 用途不同。
    const contextWindow = preparedCall?.context?.contextWindow
    const systemPromptUpdate = preparedCall?.systemPromptUpdate
    const requestContext: RequestContext = {
      provider: config.provider,
      model: config.model,
      ...contextWindow === undefined ? {} : { contextWindow },
      ...systemPromptUpdate === undefined ? {} : { systemPromptUpdate },
    }
    const previousContext = session.requestContext()
    if (previousContext?.provider !== requestContext.provider
      || previousContext.model !== requestContext.model
      || previousContext.contextWindow !== requestContext.contextWindow
      || previousContext.systemPromptUpdate !== requestContext.systemPromptUpdate) {
      session.append('request/context', requestContext)
    }
    signal.throwIfAborted()

    // canonicalHeader is shallow; append logs a detached snapshot, not these local values.
    deepFreeze(header)
    // 这里能回答“模型到底看到了什么”。只提取当前有效的消息，排队、轮次开始和失败尝试等事件不会变成对话。
    // 例如读完合同后的请求包含用户问题、模型发出的工具调用和工具返回的合同内容。
    const boundaryMessages = session.deriveMessages()
    // 长对话中多次请求常共享同一批旧消息。WeakSet 按对象身份跳过已冻结的消息，也允许旧对象被回收。
    for (const message of boundaryMessages) {
      if (this.frozenMessages.has(message)) continue
      deepFreeze(message)
      this.frozenMessages.add(message)
    }
    Object.freeze(boundaryMessages)
    // 消息内容、数组和外层请求都禁止被改写。signal 仍能接收取消通知，让正在进行的请求及时停止。
    const request = markAgentLoopRequest(Object.freeze({
      ...header.config,
      messages: boundaryMessages,
      toolHistory: session.toolHistory(),
      ...header.tools !== undefined ? { tools: header.tools } : {},
      sessionId: this.session.id,
      signal,
    }))
    return request
  }
  //---------------------------------构造最终模型请求end----------------------------
}
