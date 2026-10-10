/** 模拟HTTP认证校验真实来源与持久化令牌，不接受请求伪造主体。 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPaperRequestOrigin, loadPaperApiToken, paperCommandActor, parsePaperAllowedOrigin } from '../src/paper-http-auth.ts'

const directories: string[] = []
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), writeFile: vi.fn(actual.writeFile) }
})
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})
const token = 'a'.repeat(64)

describe('模拟HTTP主体认证', () => {
  it('可信浏览器只能无令牌创建账户，外部令牌调用形成独立主体', () => {
    const origin = parsePaperAllowedOrigin('http://127.0.0.1:8765')
    const browser = { host: origin.host, origin: origin.origin }
    expect(paperCommandActor(browser, origin, token, true)).toEqual({ kind: 'human', id: 'browser:local', name: '本地用户' })
    expect(() => paperCommandActor(browser, origin, token, false)).toThrow()
    expect(paperCommandActor({ host: origin.host, authorization: `Bearer ${token}` }, origin, token, false))
      .toEqual({ kind: 'agent', id: 'api:local', name: '外部API客户端' })
  })

  it('Host与Origin必须精确对应部署来源，可信Host无Origin可只读', () => {
    const origin = parsePaperAllowedOrigin('http://127.0.0.1:8765')
    expect(() => { checkPaperRequestOrigin({ host: origin.host }, origin) }).not.toThrow()
    expect(() => { checkPaperRequestOrigin({ host: 'evil.test:8765' }, origin) }).toThrow()
    expect(() => { checkPaperRequestOrigin({ host: origin.host, origin: 'http://evil.test' }, origin) }).toThrow()
  })

  it('首次创建强随机令牌，重复加载保留同一文件内容', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-auth-'))
    directories.push(directory)
    const path = join(directory, 'private', 'token')
    const created = await loadPaperApiToken(path)
    expect(created).toMatch(/^[a-f0-9]{64}$/)
    expect(await loadPaperApiToken(path)).toBe(created)
    expect((await readFile(path, 'utf8')).trim()).toBe(created)
    expect(writeFile).toHaveBeenCalledWith(path, `${created}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  })

  it.each(['broken', 'ftp://local', 'http://user:password@local', 'http://local/path', 'http://local?q=1', 'http://local#x'])
  ('无效部署来源在挂载前拒绝：%s', (value) => { expect(() => parsePaperAllowedOrigin(value)).toThrow() })

  it.each([undefined, 'evil.test:8765', '127.0.0.1:8766'])('拒绝缺失或错误Host：%s', (host) => {
    expect(() => { checkPaperRequestOrigin({ host }, parsePaperAllowedOrigin('http://127.0.0.1:8765')) }).toThrow()
  })

  it.each(['null', 'http://evil.test', 'http://127.0.0.1:8765/', 'https://127.0.0.1:8765'])('拒绝其他来源：%s', (origin) => {
    expect(() => { checkPaperRequestOrigin({ host: '127.0.0.1:8765', origin }, parsePaperAllowedOrigin('http://127.0.0.1:8765')) }).toThrow()
  })

  it.each([undefined, '', 'Basic token', `Bearer ${'b'.repeat(64)}`, 'Bearer short', `Bearer ${token} extra`])
  ('外部创建账户同样要求有效令牌：%s', (authorization) => {
    const origin = parsePaperAllowedOrigin('http://127.0.0.1:8765')
    expect(() => paperCommandActor({ host: origin.host, authorization }, origin, token, true)).toThrow()
  })

  it('浏览器携带错误认证头不得回退到免令牌身份，Host大小写不影响匹配', () => {
    const origin = parsePaperAllowedOrigin('https://LOCAL.test:8765')
    const headers = { host: 'LOCAL.test:8765', origin: origin.origin, authorization: 'Bearer wrong' }
    expect(() => paperCommandActor(headers, origin, token, true)).toThrow()
    expect(() => { checkPaperRequestOrigin({ host: 'LOCAL.test:8765' }, origin) }).not.toThrow()
  })

  it.each(['', ' '.repeat(64), 'a'.repeat(63), 'z'.repeat(64), `${token}\nmalicious`])('拒绝已存在的弱或损坏令牌', async (contents) => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-invalid-token-'))
    directories.push(directory)
    const path = join(directory, 'token')
    await writeFile(path, contents)
    await expect(loadPaperApiToken(path)).rejects.toThrow('令牌')
    expect(await readFile(path, 'utf8')).toBe(contents)
  })

  it('创建竞争的EEXIST重读获胜者文件，不覆盖已创建令牌', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-token-race-'))
    directories.push(directory)
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' })).mockResolvedValueOnce(`${token}\n`)
    vi.mocked(writeFile).mockRejectedValueOnce(Object.assign(new Error('exists'), { code: 'EEXIST' }))
    expect(await loadPaperApiToken(join(directory, 'token'))).toBe(token)
  })

  it('读取或写入权限错误直接失败，不作为缺失文件重试', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-paper-token-denied-'))
    directories.push(directory)
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    vi.mocked(readFile).mockRejectedValueOnce(denied)
    await expect(loadPaperApiToken(join(directory, 'token'))).rejects.toBe(denied)
    vi.mocked(writeFile).mockRejectedValueOnce(denied)
    await expect(loadPaperApiToken(join(directory, 'token'))).rejects.toBe(denied)
  })
})
