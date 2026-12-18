/** Shared pure fold of the Session's turn and step events. */
import type { TurnBoundaryProjection } from './types.ts'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z as zod } from 'zod'

const sessionSeqSchema = zod.number().int().nonnegative().transform(brandNumber<SessionSeq>)

const turnBoundaryProjectionSchema: zod.ZodType<TurnBoundaryProjection> = zod.object({
  openTurnStartSeq: sessionSeqSchema.nullable(),
  lastStepStartSeq: sessionSeqSchema.nullable(),
  lastStepBoundary: zod.object({
    kind: zod.union([zod.literal('start'), zod.literal('end')]),
    seq: sessionSeqSchema,
  }).nullable(),
  lastTurn: zod.number().int().nonnegative(),
})

/** Host projection of agent turn and step boundaries. */
export const turnBoundaryProjectionDefinition = {
  // 投影是逐条读入事件后得到的状态。这里保留轮次和步骤的位置，供注册表的 turnBoundaryOf(session) 查询。
  key: 'turnBoundary',
  stateVersion: 2,
  stateSchema: turnBoundaryProjectionSchema,
  init: () => ({
    openTurnStartSeq: null,
    lastStepStartSeq: null,
    lastStepBoundary: null,
    lastTurn: 0,
  }),
  apply: (state, event) => {
    // 例如第 3 轮从 seq 80 开始，openTurnStartSeq 会变成 80，lastTurn 则是 3。展开 state 会保留其余字段。
    switch (event.type) {
      case 'turn/start':
        return {
          ...state,
          openTurnStartSeq: event.seq,
          lastTurn: event.data.turn,
        }
      case 'turn/end':
        // 结束时只清除“当前打开的轮次”。lastTurn 仍为 3，恢复后可接着从第 4 轮开始。
        return {
          ...state,
          openTurnStartSeq: null,
        }
      case 'step/start':
        return {
          ...state,
          lastStepStartSeq: event.seq,
          lastStepBoundary: { kind: 'start', seq: event.seq },
        }
      case 'step/end':
        // 最近一次开始的位置仍在 lastStepStartSeq 中。即使下一轮尚未开始步骤，这个值也可能来自上一轮。
        return {
          ...state,
          lastStepBoundary: { kind: 'end', seq: event.seq },
        }
      default:
        return state
    }
  },
} satisfies ProjectionDefinition<'turnBoundary', TurnBoundaryProjection>
