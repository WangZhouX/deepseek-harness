/** 校验公开行情入口配置及官方网页注入的卸载生命周期。 */
import { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'
import { expect, it } from 'vitest'
import { Config, apply } from '../src/index.ts'

it('只接受明确配置且无用户凭据的 HTTP(S) 地址', () => {
  expect(Config({ marketUrl: 'http://127.0.0.1:4192' })).toEqual({ marketUrl: 'http://127.0.0.1:4192/' })
  expect(Config({ marketUrl: 'https://markets.example.test/path' })).toEqual({ marketUrl: 'https://markets.example.test/path' })
  expect(() => Config({})).toThrow()
  for (const marketUrl of ['', '/market', 'file:///market', 'javascript:alert(1)', 'https://user:secret@example.test']) {
    expect(() => Config({ marketUrl })).toThrow()
  }
})

it('通过官方注入事件发布地址，卸载后撤销该事件监听', async () => {
  const ctx = new Context()
  const loaded = ctx.plugin({ Config, apply }, { marketUrl: 'http://127.0.0.1:4192/' })
  try {
    await loaded.await()
    const table: IndexInjection[] = []
    await ctx.parallel('webserver/index-inject', table)
    expect(table).toEqual([{ kind: 'global', name: '__DSH_TRADING_CONFIG__', value: { marketUrl: 'http://127.0.0.1:4192/' } }])
    await loaded.dispose()
    const removed: IndexInjection[] = []
    await ctx.parallel('webserver/index-inject', removed)
    expect(removed).toEqual([])
  } finally { await ctx.fiber.dispose() }
})
