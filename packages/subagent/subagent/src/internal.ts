/**
 * Continuation integration markers and host adapters outside the public
 * Service Definition and model-facing Agent messaging contract.
 * @module @deepseek-ai/dsh-subagent/internal
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type SubagentRuntime from './index.ts'
import type { SubagentDelivery } from './control-types.ts'

/** Process-stable identity carried only by the standard adjacent-Agent messaging tool. */
export const adjacentAgentSendMessageTool = Symbol.for('dsh.subagent.adjacentAgentSendMessageTool')

/**
 * Mark the standard adjacent-Agent messaging tool without changing its model-visible schema.
 * @param definition - the standard `send_message` definition.
 * @returns the same definition with its internal identity installed.
 */
export function markAdjacentAgentSendMessageTool(definition: ToolDefinition): ToolDefinition {
  Object.defineProperty(definition, adjacentAgentSendMessageTool, { value: true })
  return definition
}

/**
 * Test whether one visible definition is the standard adjacent-Agent messaging tool.
 * @param definition - the scope-resolved `send_message` candidate.
 * @returns whether the definition carries the internal standard-tool identity.
 */
export function isAdjacentAgentSendMessageTool(definition: ToolDefinition | undefined): boolean {
  return definition !== undefined
    && (definition as ToolDefinition & { [adjacentAgentSendMessageTool]?: true })[adjacentAgentSendMessageTool] === true
}

/**
 * Process-stable symbol-keyed host delivery shared by the bundled runtime
 * entry and this unbundled internal subpath.
 * @internal
 */
export const deliverSubagentPrompt = Symbol.for('dsh.subagent.deliverPrompt')

/** 宿主回调在原消息投递前执行的协议版本；root与internal产物必须同时提供该版本。 */
export const HOST_PROMPT_BEFORE_ACCEPT_PROTOCOL = 1

/**
 * 原消息投递前的同步复核，只能验证或抛错，不能异步工作或持久写入。
 * @returns undefined；拒绝时同步抛错，SDK不会投递原消息。
 */
export type HostPromptFinalCheck = () => undefined

/**
 * 同进程宿主在原消息进入inbox之前复核；预生成编号不证明接纳。
 * @param agent - 已完成冷准备的确切目标实例。
 * @param messageId - 将由SDK投递的原消息编号。
 * @returns 可省略的同步最终复核；SDK在所有await结束后调用，再同步复验并投递。
 */
export type HostPromptBeforeAccept = (agent: Agent, messageId: MessageId) => Promise<void | HostPromptFinalCheck>

/** Runtime face required by the host-only prompt adapters. */
export interface HostPromptDeliverer {
  [deliverSubagentPrompt](
    parent: Agent,
    childId: SessionId,
    content: ContentBlock[],
    source: MessageSource,
    signal: AbortSignal,
    delivery: SubagentDelivery,
    beforeAccept?: HostPromptBeforeAccept,
  ): Promise<MessageId>
}

/**
 * Queue one host-protocol message without exposing another Service operation.
 * @param runtime - subagent runtime owning continuation residency.
 * @param parent - exact live direct parent authorizing delivery.
 * @param childId - durable direct-child session id.
 * @param content - host-authored content to deliver.
 * @param source - durable host-protocol source descriptor.
 * @param signal - caller cancellation before inbox acceptance.
 * @param beforeAccept - 冷恢复及组合完成后的宿主复核；拒绝时原消息未投递，不回滚回调自身副作用。
 * @returns the accepted message's inbox id.
 */
export function queueHostSubagentPrompt(
  runtime: SubagentRuntime,
  parent: Agent,
  childId: SessionId,
  content: ContentBlock[],
  source: MessageSource,
  signal: AbortSignal,
  beforeAccept?: HostPromptBeforeAccept,
): Promise<MessageId> {
  return (runtime as unknown as HostPromptDeliverer)[deliverSubagentPrompt](
    parent,
    childId,
    content,
    source,
    signal,
    'queue',
    beforeAccept,
  )
}

/**
 * Steer one host-protocol message without exposing another Service operation.
 * @param runtime - subagent runtime owning continuation residency.
 * @param parent - exact live direct parent authorizing delivery.
 * @param childId - durable direct-child session id.
 * @param content - host-authored content to deliver.
 * @param source - durable host-protocol source descriptor.
 * @param signal - caller cancellation before inbox acceptance.
 * @param beforeAccept - 冷恢复及组合完成后的宿主复核；不得递归等待同目标投递或排空。
 * @returns the accepted message's inbox id.
 */
export function steerHostSubagentPrompt(
  runtime: SubagentRuntime,
  parent: Agent,
  childId: SessionId,
  content: ContentBlock[],
  source: MessageSource,
  signal: AbortSignal,
  beforeAccept?: HostPromptBeforeAccept,
): Promise<MessageId> {
  return (runtime as unknown as HostPromptDeliverer)[deliverSubagentPrompt](
    parent,
    childId,
    content,
    source,
    signal,
    'steer',
    beforeAccept,
  )
}
