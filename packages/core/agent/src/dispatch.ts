/**
 * Agent-scoped dispatch and prompt assembly helpers. The fused dispatcher
 * {@link agentEvents} couples the agent subject to its scope carrier, so the
 * scope key and the payload's `agent` cannot diverge; repeat dispatchers (the
 * loop driver) build it once in the agent's constructor and reuse it.
 * @module @deepseek-ai/dsh-agent/dispatch
 */

import type { Context, Events } from '@deepseek-ai/cordis'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { Agent } from './types.ts'

/** Extract the parameter tuple from an event handler type (its `this` is not part of the tuple). */
type Params<F> = F extends (...args: infer P) => unknown ? P : never
/** Extract the return type from an event handler type. */
type Return<F> = F extends (...args: never[]) => infer R ? R : never

/**
 * The event names whose subject is an agent: the handler's first parameter is
 * a payload object carrying the `agent` subject AND the handler declares a
 * `Scoped<Agent>` `this` (the scope-carrier contract). The `this` check keeps
 * accidental payload-happens-to-carry-an-Agent events (or zero-arg events,
 * whose parameter tuple would satisfy a bare rest-tuple check via callability)
 * out of the fused-dispatch surface.
 */
export type AgentSubjectEvent = {
  // 先检查事件是否按智能体限定接收范围，再检查第一个参数是否带 agent。两项都满足才保留这个事件名。
  [K in keyof Events]: Events[K] extends (this: Scoped<Agent>, ...args: infer P) => unknown
    ? P extends [infer Payload, ...unknown[]]
      ? Payload extends { agent: Agent } ? K : never
      : never
    : never
}[keyof Events]

/** The full payload object of one agent-subject event. */
type PayloadOf<K extends AgentSubjectEvent> = Params<Events[K]> extends [infer Payload, ...unknown[]] ? Payload : never

/** The event arguments AFTER the payload: the waterfall `next` when present. */
type Tail<K extends AgentSubjectEvent> = Params<Events[K]> extends [unknown, ...infer R] ? R : never

/**
 * The payload as emit-side callers pass it: the full payload minus the agent
 * field, which the fused dispatcher injects so subject and scope key cannot
 * diverge.
 */
type PayloadRest<K extends AgentSubjectEvent> = Omit<PayloadOf<K> & object, 'agent'>

/**
 * The fused dispatcher {@link agentEvents} returns: each method dispatches the
 * named agent-subject event with the agent's scope carrier as `thisArg` and
 * the agent itself injected into the payload.
 */
export interface AgentEventDispatch {
  // 对照 agent.ts 的三个调用点看返回类型。K 是事件名，决定 payload 的字段和监听器的返回类型。
  // ① agent/status 只通知状态变化，调用方不消费监听器的结果。
  /**
   * Fire-and-forget notification in the agent's scope. Every listener is
   * invoked; synchronous throws and returned-promise rejections are logged and
   * contained per listener, so a notification cannot veto lifecycle progress
   * or starve a later observer.
   * @param name - the agent-subject event to emit.
   * @param payload - the event's payload fields; `agent` is injected.
   */
  emit<K extends AgentSubjectEvent>(name: K, payload: PayloadRest<K>): void
  // ② agent/before-tool-step 要等插件准备好工具。serial 总是返回 Promise，调用方用 await 等待。
  /**
   * Awaited in-order dispatch (Cordis `serial`) in the agent's scope.
   * @param name - the agent-subject event to dispatch.
   * @param payload - the event's payload fields; `agent` is injected.
   * @returns the serial chain's result (the first bail value, if any).
   */
  serial<K extends AgentSubjectEvent>(name: K, payload: PayloadRest<K>): Promise<Awaited<Return<Events[K]>>>
  // ③ agent/pre-step 的监听器接收 (payload, next)，所以 Tail<K> 只剩 [next]。
  // 调用方在这里传入默认处理函数，最终拿到的是最外层返回的 Promise<PreStepDecision>。
  /**
   * Around-middleware dispatch (Cordis `waterfall`) in the agent's scope. The
   * declared event parameters already end with the `next` callback, so `rest`
   * is exactly the event's arguments after the payload — the final element
   * being the innermost `next` (the default the listener chain wraps).
   * @param name - the agent-subject event to dispatch.
   * @param payload - the event's payload fields; `agent` is injected.
   * @param rest - the event's arguments after the payload (the `next` callback).
   * @returns the waterfall's composed result.
   */
  waterfall<K extends AgentSubjectEvent>(name: K, payload: PayloadRest<K>, ...rest: Tail<K>): Return<Events[K]>
}

/**
 * Build the fused scope carrier for one agent subject.
 *
 * The carrier is a stateless routing object. {@link agentEvents} accepts an
 * existing carrier, so callers that dispatch repeatedly for the same agent
 * (the loop driver) build it once in the agent's constructor and reuse it,
 * keeping hot-path dispatches allocation-free.
 * @param agent - the subject agent and scope key.
 * @returns the carrier passed as the event dispatcher `this` value.
 */
export function agentCarrier(agent: Agent): Scoped<Agent> {
  // 第一个 agent 是事件涉及的对象，第二个 agent 是筛选监听器时使用的作用域标识。
  return scopeTarget(agent, agent)
}

/**
 * Build a dispatcher that couples the agent subject to its scope carrier.
 * @param ctx - the context to dispatch through (any context of the app).
 * @param agent - the subject agent; also the scope-carrier key.
 * @param carrier - the scope carrier to dispatch through; defaults to
 * {@link agentCarrier} for the agent. Pass a constructor-built carrier to
 * avoid rebuilding it for every dispatch.
 * @returns the fused dispatcher.
 */
export function agentEvents(ctx: Context, agent: Agent, carrier: Scoped<Agent> = agentCarrier(agent)): AgentEventDispatch {
  // The ordinary dispatch methods forward through Cordis' variadic mixins. The
  // fused (carrier, name, payload, ...rest) tuple is provably a valid argument
  // list for the matching thisArg overload, but TypeScript cannot relate the
  // generic Tail<K> spread back to that overload's conditional parameter
  // tuple — hence one contained, shape-preserving cast per method.
  // 例如发送 agent/status 时，调用方只传 { status }。后写入的 agent 保证事件内容与分发范围指向同一实例。
  const fused = <K extends AgentSubjectEvent>(payload: PayloadRest<K>): PayloadOf<K> =>
    // The dispatcher owns the subject injection; callers pass PayloadRest, so
    // the fused record is exactly the declared payload. The spread comes
    // first, so a structurally acceptable payload that happens to carry an
    // `agent` field can never override the injected subject.
    ({ ...payload, agent } as PayloadOf<K>)
  return {
    emit(name, payload) {
      // 状态通知允许多个观察者独立处理。即使其中一个抛错，后面的观察者仍能收到通知。
      // `emit()` runs every listener but throws an AggregateError for any that
      // fails, and logs rejected listener promises. Agent notifications are
      // non-vetoing, so resolve the same filtered callback set ourselves and
      // contain both failure modes independently.
      const args: unknown[] = [carrier, name, fused(payload)]
      // dispatch 先从同一个 args 数组取走 carrier 和 name，按作用域与事件名筛选监听器。
      // 因此下面 callback(...args) 只传一个参数。以 agent/status 为例，监听器收到 { status, agent }。
      const callbacks = ctx.events.dispatch('emit', args)
      for (const callback of callbacks) {
        try {
          // 这里直接调用，监听器的同步代码会立即执行。若 A 返回 Promise，循环无需等它完成就能调用 B。
          const returned: unknown = callback(...args)
          // .catch 负责记录异步失败，void 表示丢弃这条链返回的 Promise。这里没有 await。
          void Promise.resolve(returned).catch((error: unknown) => {
            ctx.logger.warn(`agent event "${name}" listener rejected: ${String(error)}`)
          })
        } catch (error: unknown) {
          // 监听器在返回前同步抛错时，走这一支。try 放在循环里面，后续监听器仍有机会执行。
          ctx.logger.warn(`agent event "${name}" listener threw: ${String(error)}`)
        }
      }
    },
    async serial(name, payload) {
      // ctx.serial 负责逐个等待。A 完成后，分发器根据 A 的返回值决定是否用同一份 payload 调用 B。
      // 返回 undefined、null 或 false 才继续，其他值会提前结束并返回。抛错或 Promise 被拒绝也会中断并向上传播。
      // agent/before-tool-step 约定返回 undefined。等准备工作完成后，主循环才用 ToolStep.capture 固定本步工具列表。
      // 这里和下方的 as 仅用于适配重载，调用方看到的返回类型由上面的 AgentEventDispatch 定义。
      // oxlint-disable-next-line typescript/unbound-method -- the events mixin accessor returns a pre-bound function
      const serial = ctx.serial as (thisArg: Scoped<Agent>, name: string, ...args: unknown[]) => Promise<never>
      return await serial(carrier, name, fused(payload))
    },
    waterfall(name, payload, ...rest) {
      // 形参里的 ...rest 收集剩余参数，下面调用时再展开。以 agent/pre-step 为例，它携带默认处理函数。
      // 每层监听器自己决定是否调用 next()，每层最多调用一次。最后一层调用 next() 时执行默认处理，没监听器时直接执行。
      // 若 A、B 都执行 await next()，顺序是 A 前 → B 前 → 默认处理 → B 后 → A 后。结果沿原路返回。
      // 例如 model-selection.ts 会检查下游决定，再按需插入模型切换提醒。
      // 若某层不调用 next() 就返回 { kind: 'reject' }，其下游和默认处理都会跳过，外层仍会收到这个决定。
      // oxlint-disable-next-line typescript/unbound-method -- the events mixin accessor returns a pre-bound function
      const waterfall = ctx.waterfall as (thisArg: Scoped<Agent>, name: string, ...args: unknown[]) => never
      return waterfall(carrier, name, fused(payload), ...rest)
    },
  }
}

/**
 * Emit one contained agent notification without allocating a retained dispatcher.
 * @param ctx - the context to dispatch through.
 * @param agent - the subject agent and scope key.
 * @param name - the agent-subject event to emit.
 * @param payload - the event's payload fields; `agent` is injected.
 */
export function emitAgentEvent<K extends AgentSubjectEvent>(
  ctx: Context,
  agent: Agent,
  name: K,
  payload: PayloadRest<K>,
): void {
  agentEvents(ctx, agent).emit(name, payload)
}

/**
 * Build the prompt assembly context with agent, Session, and scope set together, so
 * agent-scoped prompt and tool contributions cannot be silently omitted.
 * @param agent - the agent the assembly is for.
 * @param signal - the current turn's explicit control signal, when assembly belongs to a turn.
 * @returns the context to pass to `assemble()`.
 */
export function assembleContextFor(agent: Agent, signal?: AbortSignal): AssembleContext {
  // agent 供插件读取实例信息，scope 用同一个对象决定哪些局部注册可见。session 直接引用该实例的会话。
  // 末尾等价于 ...(signal === undefined ? {} : { signal })。没有信号时展开空对象，结果里就没有 signal 属性。
  return { agent, session: agent.session, scope: agent, ...signal === undefined ? {} : { signal } }
}
