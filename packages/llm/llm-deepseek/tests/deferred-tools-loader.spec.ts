/** 真实Loader、同一Agent及公开持久化冷读覆盖动态延迟工具的完整请求。 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { projectToolUpdates } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import * as Messages from '@deepseek-ai/dsh-llm-deepseek-api-key'
import { adapter, assemble, end, server, sourceModuleLoader, sse, start, textEvents, user } from './helpers.ts'

const compatibilityName = 'DeepSeekDeferredToolPlaceholderV1'
const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()!()
  vi.unstubAllEnvs()
})

async function boot(reply: Parameters<typeof server>[0]) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-deferred-loader-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DEEPSEEK_API_KEY', '')
  const http = await server(reply)
  cleanup.push(() => http.close())
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(home).href + '/'
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', LlmRuntime], ['@deepseek-ai/dsh-session', SessionStore],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlSessionPersistence],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry], ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime], ['@deepseek-ai/dsh-agent', AgentRegistry], ['@deepseek-ai/dsh-agent-loop', AgentLoop],
    ['@deepseek-ai/dsh-credentials-local', LocalCredentials], ['@deepseek-ai/dsh-llm-deepseek-api-key', Messages],
  ])
  await writeFile(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: isolated-fixture-key\n', { mode: 0o600 })
  const root = join(home, 'sessions')
  const config = join(home, 'cordis.yml')
  await writeFile(config, JSON.stringify([...modules.keys()].map(name => ({ name,
    ...name === '@deepseek-ai/dsh-session-persistence-jsonl' ? { config: { root, compression: 'none' } }
      : name === '@deepseek-ai/dsh-agent-loop' ? { config: { agents: [] } }
        : name === '@deepseek-ai/dsh-credentials-local' ? { config: { path: join(home, '.credentials.yaml'), watch: false } }
          : name === '@deepseek-ai/dsh-llm-deepseek-api-key' ? { config: { baseURL: http.url, apiKeyEnv: 'DEEPSEEK_API_KEY' } } : {},
  }))))
  for (const name of modules.keys()) {
    const directory = join(home, 'node_modules', name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version: '0.1.3-alpha.1', type: 'module' }))
  }
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = sourceModuleLoader(async (name) => {
    if (!modules.has(name)) throw new Error(`隔离Loader不允许模块${name}`)
    return modules.get(name)
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  return { ctx, http, root }
}

async function send(agent: Agent, text: string) {
  agent.followup(user(text))
  await agent.whenIdle()
  expect(agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

function realCall(name: string, index = 0) {
  return [{ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `call-${index}`, name, input: {} } },
    { type: 'content_block_stop', index }]
}

async function fingerprints(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) for (const [name, hash] of Object.entries(await fingerprints(path))) result[`${entry.name}/${name}`] = hash
    else result[entry.name] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  return result
}

describe('DeepSeek延迟工具真实组合', () => {
  it('同一Agent零工具预热后动态新增18工具，真实调用及公开JSONL冷读完全重建请求', async () => {
    let requestPrefix: readonly SessionEvent[] = []
    let capturedBody: Record<string, unknown> | undefined
    const composition = await boot((response, count) => {
      const body = composition.http.requests[count - 1]!.body
      const tools = body.tools as { name: string; defer_loading?: boolean }[] | undefined
      if (tools?.length && tools.every(tool => tool.defer_loading === true)) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'At least one non-deferred tool is required.' } }))
      } else if (count === 2) {
        requestPrefix = current.session.snapshotEvents()
        capturedBody = structuredClone(body)
        response.end(sse([start, ...realCall('fixture_0'), ...end('tool_use')]))
      } else response.end(sse(textEvents))
    })
    const { ctx, http, root } = composition
    const current = await ctx.agentLoop.create(SessionId('same-agent-deferred'), { provider: 'deepseek-official', model: 'deepseek-flash' })
    await send(current, '先以零工具预热')
    const bootstrap = current.session.snapshotEvents(), bootstrapJson = JSON.stringify(bootstrap)
    expect(http.requests[0]!.body.tools).toEqual([])
    let dispatches = 0
    for (let index = 0; index < 18; index++) ctx.tools.register(defineContentToolFixture({ name: `fixture_${index}`, description: `真实隔离工具${index}`, parameters: {},
      execute: async () => { dispatches++; return [{ type: 'text', text: '真实工具结果' }] } }))
    await send(current, '使用本轮新增的工具')
    expect(dispatches).toBe(1)
    expect(http.requests).toHaveLength(3)
    const declarations = http.requests[1]!.body.tools as { name: string; defer_loading?: boolean }[]
    expect(declarations).toHaveLength(19)
    expect(declarations.slice(0, 18).every(tool => tool.defer_loading === true)).toBe(true)
    expect(declarations[18]).toMatchObject({ name: compatibilityName })
    expect(declarations[18]!.defer_loading).toBeUndefined()
    const logged = current.session.snapshotEvents()
    expect(logged.filter(event => event.type === 'tool/call')).toHaveLength(1)
    expect(logged.filter(event => event.type === 'tool/call')[0]).toMatchObject({ data: { name: 'fixture_0' } })
    expect(JSON.stringify(logged.slice(0, bootstrap.length))).toBe(bootstrapJson)
    expect(JSON.stringify(logged)).not.toContain(compatibilityName)
    await ctx.sessions.flush(current.session)
    // 卸载真实写入者后，用新的公开Persistence实例冷读；不借内存Session缓存。
    await ctx.fiber.dispose()
    const before = await fingerprints(root)
    const cold = new Context()
    cleanup.push(() => cold.fiber.dispose())
    await cold.plugin(JsonlSessionPersistence, { root, compression: 'none' })
    const handle = await cold.sessionPersistence.open(current.session.id, 'read')
    try {
      const read = await handle.read()
      expect(read.events).toEqual(logged)
      const restored = Session.fromRestore(
        handle.id, read.events.slice(0, requestPrefix.length), handle.header, handle.inheritedEventCount, read.eventState,
      )
      const header = restored.requestHeader()!
      const history = restored.toolHistory()
      const projection = projectToolUpdates(restored.deriveMessages(), header.tools, 'addition-only', history)
      const saved = JSON.stringify(read.events)
      await assemble(adapter({ baseURL: http.url }).stream({ ...header.config, sessionId: restored.id,
        messages: [...projection.messages], tools: [...projection.tools ?? []], toolHistory: history }))
      const rebuilt = http.requests[3]!.body
      expect(rebuilt).toEqual(capturedBody)
      // 来自真实Session冷读重建后的模型输入，固定能力投影的可见预期。
      const visibleTools = rebuilt.tools as { name: string; defer_loading?: true }[]
      const visibleMessages = rebuilt.messages as { content: { type: string; tool?: { name: string } }[] }[]
      expect({ tools: visibleTools.map(tool => ({ name: tool.name, ...tool.defer_loading === true ? { defer_loading: true } : {} })),
        tool_addition: visibleMessages.flatMap(message => message.content.filter(block => block.type === 'tool_addition').map(block => block.tool!.name)),
      }).toMatchInlineSnapshot(`
        {
          "tool_addition": [
            "fixture_0",
            "fixture_1",
            "fixture_10",
            "fixture_11",
            "fixture_12",
            "fixture_13",
            "fixture_14",
            "fixture_15",
            "fixture_16",
            "fixture_17",
            "fixture_2",
            "fixture_3",
            "fixture_4",
            "fixture_5",
            "fixture_6",
            "fixture_7",
            "fixture_8",
            "fixture_9",
          ],
          "tools": [
            {
              "defer_loading": true,
              "name": "fixture_0",
            },
            {
              "defer_loading": true,
              "name": "fixture_1",
            },
            {
              "defer_loading": true,
              "name": "fixture_10",
            },
            {
              "defer_loading": true,
              "name": "fixture_11",
            },
            {
              "defer_loading": true,
              "name": "fixture_12",
            },
            {
              "defer_loading": true,
              "name": "fixture_13",
            },
            {
              "defer_loading": true,
              "name": "fixture_14",
            },
            {
              "defer_loading": true,
              "name": "fixture_15",
            },
            {
              "defer_loading": true,
              "name": "fixture_16",
            },
            {
              "defer_loading": true,
              "name": "fixture_17",
            },
            {
              "defer_loading": true,
              "name": "fixture_2",
            },
            {
              "defer_loading": true,
              "name": "fixture_3",
            },
            {
              "defer_loading": true,
              "name": "fixture_4",
            },
            {
              "defer_loading": true,
              "name": "fixture_5",
            },
            {
              "defer_loading": true,
              "name": "fixture_6",
            },
            {
              "defer_loading": true,
              "name": "fixture_7",
            },
            {
              "defer_loading": true,
              "name": "fixture_8",
            },
            {
              "defer_loading": true,
              "name": "fixture_9",
            },
            {
              "name": "DeepSeekDeferredToolPlaceholderV1",
            },
          ],
        }
      `)
      expect(JSON.stringify(read.events)).toBe(saved)
      expect(await fingerprints(root)).toEqual(before)
    } finally { await handle.close() }
  })

  it.each(['direct', 'mixed-real-call'])('真实Agent收到%s合成调用回合失败，任何工具均零dispatch', async (mode) => {
    const { ctx, http } = await boot((response, count) => response.end(sse(count !== 2 ? textEvents : [start,
      ...(mode === 'mixed-real-call' ? realCall('fixture_real') : []), ...realCall(compatibilityName, 1), ...end('tool_use')])))
    const agent = await ctx.agentLoop.create(SessionId(`misuse-${mode}`), { provider: 'deepseek-official', model: 'deepseek-flash' })
    await send(agent, '零工具预热')
    const prefix = agent.session.snapshotEvents().length
    let dispatches = 0
    ctx.tools.register(defineContentToolFixture({ name: 'fixture_real', description: '不能在失败回合执行', parameters: {},
      execute: async () => { dispatches++; return [{ type: 'text', text: '已执行' }] } }))
    agent.followup(user('开放动态工具'))
    await agent.whenIdle()
    const suffix = agent.session.snapshotEvents().slice(prefix)
    expect(dispatches).toBe(0)
    expect(suffix.some(event => event.type === 'tool/call' || event.type === 'tool/result' || event.type === 'assistant/message')).toBe(false)
    expect(suffix.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE' } } } })
    expect(http.requests).toHaveLength(2)
  })
})
