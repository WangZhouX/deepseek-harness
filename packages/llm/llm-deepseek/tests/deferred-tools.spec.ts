/** 公开工具投影经过本地Messages约束，兼容声明不能成为可执行调用。 */
import { afterEach, describe, expect, it } from 'vitest'
import { createAssistantMessage, createDeveloperMessage, createToolResultMessage, projectToolUpdates, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk, ToolSchema } from '@deepseek-ai/dsh-llm'
import { object } from '../src/replay.ts'
import { adapter, assemble, chunks, end, options, server, sse, start, textEvents, user } from './helpers.ts'

const compatibilityName = 'DeepSeekDeferredToolPlaceholderV1'
const compatibilityDescription = 'This declaration only enables deferred tool loading. It is not executable. Never call it.'
const compatibilitySchema = { type: 'object', properties: {}, additionalProperties: false }
const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { while (cleanup.length > 0) await cleanup.pop()!() })

function declarations(count = 18): ToolSchema[] {
  return Array.from({ length: count }, (_, index) => ({ name: `paper_fixture_${index}`, description: `隔离工具${index}`, parameters: { type: 'object', properties: {}, additionalProperties: false } }))
}
function wireTools(body: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(body.tools) ? body.tools.map(tool => object(tool)) : []
}
function allDeferredRequest(): GenerateOptions {
  const tools = declarations()
  const addition = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: tools.map(tool => ({ type: 'tool-addition', toolName: tool.name })) })
  const messages = [user('初始化后开放隔离工具'), addition]
  const toolHistory = { tools: [], updates: [{ messageId: addition.id, additions: tools }] }
  const projected = projectToolUpdates(messages, tools, 'addition-only', toolHistory)
  expect(projected.tools).toHaveLength(18)
  expect(projected.tools?.every(tool => tool.deferLoading === true)).toBe(true)
  return options({ messages: [...projected.messages], tools: [...projected.tools ?? []], toolHistory })
}

/** 端点实际拒绝非空且全部延迟的声明，不用spy调用次数替代协议行为。 */
async function constrainedEndpoint() {
  let bodyOf: (count: number) => Record<string, unknown> = () => { throw new Error('端点请求尚未登记') }
  const http = await server((response, count) => {
    const tools = wireTools(bodyOf(count))
    if (tools.length > 0 && tools.every(tool => tool.defer_loading === true)) {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'At least one non-deferred tool is required.' } }))
    } else response.end(sse(textEvents))
  })
  bodyOf = count => http.requests[count - 1]!.body
  cleanup.push(() => http.close())
  return http
}

describe('DeepSeek全部延迟工具兼容请求', () => {
  it('初始零工具随后公开投影18延迟工具仍通过端点，不提前激活真实工具', async () => {
    const http = await constrainedEndpoint()
    const llm = adapter({ baseURL: http.url })
    await assemble(llm.stream(options({ tools: [] })))
    const request = allDeferredRequest(), before = JSON.stringify(request)
    const result = await assemble(llm.stream(request))
    expect(result.assembler.finish.kind).toBe('stop')
    expect(http.requests).toHaveLength(2)
    const sent = wireTools(http.requests[1]!.body)
    expect(sent).toHaveLength(19)
    expect(sent.slice(0, 18)).toEqual(request.tools?.map(tool => ({
      name: tool.name, description: tool.description, input_schema: tool.parameters, defer_loading: true,
    })))
    expect(sent[18]).toEqual({ name: compatibilityName, description: compatibilityDescription, input_schema: compatibilitySchema })
    expect(JSON.stringify(request)).toBe(before)
  })

  it('初始立即工具已被移除后仍补声明，不复活原工具或保留不支持的移除块', async () => {
    const http = await constrainedEndpoint(), baseline = { name: 'removed_initial', description: '原立即工具', parameters: {} }, added = declarations(1)[0]!
    const change = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: baseline.name }, { type: 'tool-addition', toolName: added.name }] })
    const history = { tools: [baseline], updates: [{ messageId: change.id, additions: [added] }] }
    const projected = projectToolUpdates([user(), change], [added], 'addition-only', history)
    await assemble(adapter({ baseURL: http.url }).stream(options({
      messages: [...projected.messages], tools: [...projected.tools ?? []], toolHistory: history,
    })))
    const body = http.requests[0]!.body, tools = wireTools(body)
    expect(tools.map(tool => tool.name)).toEqual([added.name, compatibilityName])
    expect(tools[0]?.defer_loading).toBe(true)
    expect(JSON.stringify(body.messages)).not.toContain('tool_removal')
    expect(JSON.stringify(body.messages)).toContain('tool_addition')
  })

  it.each([undefined, [], [declarations(1)[0]!], [{ ...declarations(1)[0]!, deferLoading: true as const }, declarations(2)[1]!]])('空或已有立即工具的请求保持原声明 %#', async (tools) => {
    const http = await constrainedEndpoint()
    await assemble(adapter({ baseURL: http.url }).stream(options({ ...(tools === undefined ? {} : { tools }) })))
    expect(http.requests[0]!.body.tools).toEqual(tools?.map(tool => ({
      name: tool.name, description: tool.description, input_schema: tool.parameters,
      ...tool.deferLoading === true ? { defer_loading: true } : {},
    })))
  })

  it('避碰同时覆盖当前工具、ToolHistory、历史调用及增删名称，重建请求完全确定', async () => {
    const http = await constrainedEndpoint()
    const named = (suffix: string): ToolSchema => ({ name: compatibilityName + suffix, description: '真实工具名字', parameters: {} })
    const addition = createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [
      { type: 'tool-addition', toolName: named('_3').name }, { type: 'tool-removal', toolName: named('_4').name },
    ] })
    const request = options({ tools: [{ ...named('_5'), deferLoading: true }],
      messages: [user(), createAssistantMessage({ source: { provider: 'deepseek-official', model: 'deepseek-flash' }, content: [{ type: 'tool-call', id: ToolCallId('old-call'), name: named('_2').name, arguments: '{}' }] }),
        createToolResultMessage({ callId: ToolCallId('old-call'), content: [{ type: 'text', text: '原工具结果' }], isError: false }), addition],
      toolHistory: { tools: [named('')], updates: [{ messageId: addition.id, additions: [named('_1')] }] } })
    const before = JSON.stringify(request)
    const llm = adapter({ baseURL: http.url })
    await assemble(llm.stream(request)); await assemble(llm.stream(structuredClone(request)))
    expect(wireTools(http.requests[0]!.body).at(-1)?.name).toBe(named('_6').name)
    expect(http.requests[1]!.body).toEqual(http.requests[0]!.body)
    expect(JSON.stringify(request)).toBe(before)
  })

  it('固定兼容声明的模型可见schema和描述快照', async () => {
    const http = await constrainedEndpoint()
    await assemble(adapter({ baseURL: http.url }).stream(allDeferredRequest()))
    expect(wireTools(http.requests[0]!.body).at(-1)).toMatchInlineSnapshot(`
      {
        "description": "This declaration only enables deferred tool loading. It is not executable. Never call it.",
        "input_schema": {
          "additionalProperties": false,
          "properties": {},
          "type": "object",
        },
        "name": "DeepSeekDeferredToolPlaceholderV1",
      }
    `)
  })
})

describe('DeepSeek不可执行声明响应拒绝', () => {
  it.each(['direct', 'preceding-text', 'preceding-thinking', 'mixed-real-call', 'fragmented', 'truncated'])('在原始tool_use开始拒绝%s，不产生该call的任何中立事件或重发', async (mode) => {
    const preceding = mode === 'preceding-text' ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '合法前置文字' } }, { type: 'content_block_stop', index: 0 },
    ] : mode === 'preceding-thinking' ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '合法前置思考' } }, { type: 'content_block_stop', index: 0 },
    ] : mode === 'mixed-real-call' ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'real-call', name: 'paper_fixture_0', input: {} } }, { type: 'content_block_stop', index: 0 },
    ] : []
    const events = [start, ...preceding, { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'compat-call', name: compatibilityName, input: {} } },
      ...(mode === 'truncated' ? [] : [{ type: 'content_block_stop', index: 1 }, ...end('tool_use')])]
    const http = await server((response) => {
      const payload = sse(events)
      if (mode === 'fragmented') { response.write(payload.slice(0, 33)); response.write(payload.slice(33, 94)); response.end(payload.slice(94)) }
      else response.end(payload)
    })
    cleanup.push(() => http.close())
    const emitted: StreamChunk[] = []
    let error: unknown
    try {
      for await (const chunk of adapter({ baseURL: http.url }).stream(allDeferredRequest())) emitted.push(chunk)
    } catch (failure) { error = failure }
    expect(error).toMatchObject({ code: 'MALFORMED_RESPONSE' })
    expect(emitted.some(chunk => chunk.type === 'tool-call-delta' && chunk.id === ToolCallId('compat-call'))).toBe(false)
    expect(emitted.some(chunk => chunk.type === 'block-start' && chunk.index === preceding.length / 2)).toBe(false)
    expect(emitted.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call' && chunk.block.id === ToolCallId('compat-call'))).toBe(false)
    expect(emitted.some(chunk => chunk.type === 'finish')).toBe(false)
    expect(http.requests).toHaveLength(1)
    if (mode === 'preceding-text') expect(emitted).toContainEqual({ type: 'text-delta', index: 0, text: '合法前置文字' })
    if (mode === 'preceding-thinking') expect(emitted).toContainEqual({ type: 'reasoning-delta', index: 0, text: '合法前置思考' })
  })

  it('只拒绝本次合成名字，真实工具即使与基础名字相同仍按原协议调用', async () => {
    const http = await server(response => response.end(sse([start, { type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: 'real-collision', name: compatibilityName, input: {} } }, { type: 'content_block_stop', index: 0 }, ...end('tool_use')])))
    cleanup.push(() => http.close())
    const output = await assemble(adapter({ baseURL: http.url }).stream(options({ tools: [{ name: compatibilityName, description: '真实工具', parameters: {}, deferLoading: true }] })))
    expect(wireTools(http.requests[0]!.body).at(-1)?.name).toBe(compatibilityName + '_1')
    expect(output.message.content).toEqual([{ type: 'tool-call', id: ToolCallId('real-collision'), name: compatibilityName, arguments: '{}' }])
    expect(output.assembler.finish.kind).toBe('tool-calls')
  })

  it('中止尚未收到兼容调用的请求沿用ABORTED且关闭连接，不补发', async () => {
    const controller = new AbortController()
    const http = await server((response) => { response.write(sse([start])); controller.abort() })
    cleanup.push(() => http.close())
    await expect(chunks(adapter({ baseURL: http.url }).stream({ ...allDeferredRequest(), signal: controller.signal }))).rejects.toMatchObject({ code: 'ABORTED' })
    expect(http.requests).toHaveLength(1)
  })
})
