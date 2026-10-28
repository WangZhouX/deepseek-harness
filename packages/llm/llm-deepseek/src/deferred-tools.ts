/** 全部延迟工具请求的确定性传输兼容；声明从不注册为可执行工具。 */
import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm'

const baseName = 'DeepSeekDeferredToolPlaceholderV1'
const description = 'This declaration only enables deferred tool loading. It is not executable. Never call it.'

/**
 * 为非空且全部延迟的请求补一个立即声明，并返回本次必须拒绝的合成名字。
 * @param options - 已按路由公开能力投影的请求，历史和真实工具保持原值。
 * @returns 原请求或仅替换工具数组的请求，以及只对本次生效的不可执行名字。
 */
export function prepareDeferredTools(options: GenerateOptions): { options: GenerateOptions; nonExecutableTool?: string } {
  if (!options.tools?.length || options.tools.some(tool => tool.deferLoading !== true)) return { options }
  const occupied = new Set(options.tools.map(tool => tool.name))
  for (const tool of options.toolHistory?.tools ?? []) occupied.add(tool.name)
  for (const update of options.toolHistory?.updates ?? []) {
    for (const tool of update.additions) occupied.add(tool.name)
  }
  // 历史调用及增删块也属于名字空间；冷读同一日志必须重建同一个名字。
  for (const message of options.messages) for (const block of message.content) {
    if (block.type === 'tool-call') occupied.add(block.name)
    else if (block.type === 'tool-addition' || block.type === 'tool-removal') occupied.add(block.toolName)
  }
  let name = baseName
  for (let suffix = 1; occupied.has(name); suffix++) name = `${baseName}_${suffix}`
  const declaration: ToolSchema = { name, description, parameters: { type: 'object', properties: {}, additionalProperties: false } }
  return { options: { ...options, tools: [...options.tools, declaration] }, nonExecutableTool: name }
}
