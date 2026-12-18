/**
 * The `turn` family of the Workspace registry's archive admission: whether a
 * Session's own Agent is inside a turn, and its cancel when the Session is
 * archived with its work. Installed by the registry's constructor, so it
 * answers for every Agent the registry publishes.
 *
 * @module @deepseek-ai/dsh-agent
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import type { Agent } from './types.ts'

/**
 * Answer `workspace/session-activity` with the `turn` family while the
 * Session's Agent is running (a turn waiting for an approval or an answer
 * included), and `workspace/session-stop` by cancelling that turn the way
 * the user's own stop does — `agent.cancel({ kind: 'user' })`, but without
 * the stop button's `keepInbox`, so queued input is discarded with a logged
 * inbox splice instead of waking the archived Session later. Nothing is
 * awaited to settlement. Both listeners live as long as `ctx`'s fiber.
 * @param ctx - the registry's registration context.
 * @param lookup - the registry's live-Agent lookup by Session id.
 */
export function installTurnArchiveAdmission(ctx: Context, lookup: (sessionId: SessionId) => Agent | undefined): void {
  // index.ts 传入的是按 ID 查询实例的函数。每次收到事件才查，避免一直持有已经释放的旧实例。
  ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    // 等待用户批准时轮次仍在进行。这里只报告活动，调用 next() 还可以保留其他模块报告的活动。
    const running = lookup(sessionId)?.status === 'running'
    const rest = await next()
    if (!running) return rest
    const own: SessionActivity = { kind: 'turn' }
    return [own, ...rest]
  })
  ctx.on('workspace/session-stop', ({ sessionId }) => {
    // 收到停止请求才取消运行中的工作。这里省略 keepInbox，排队输入也会被清理，后续不会因这些消息再次唤醒。
    const agent = lookup(sessionId)
    if (agent?.status === 'running') agent.cancel({ kind: 'user' })
  })
}
