/** 模拟账户 HTTP 客户端保留错误与取消，创建成功后由调用方另读服务快照。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPaperAccount, readPaperSnapshot } from '../src/web/paper-data.ts'

const meta = { revision: 0, asOf: 1, pricingStatus: 'empty', historyLimit: 100, historyTruncated: false,
  policy: { makerFeeRate: '0.0002', takerFeeRate: '0.0005', maxLeverage: 20, marginModel: 'simplified-cross',
    fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' } }
const snapshot = { account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [],
  statistics: null, meta }
const draft = { name: '练习账户', initialCapital: 10000, asset: 'USDT' as const }
const signal = new AbortController().signal

afterEach(() => { vi.unstubAllGlobals() })

describe('模拟账户 HTTP 客户端', () => {
  it('读取同源快照，禁用缓存并严格解码', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(snapshot))
    vi.stubGlobal('fetch', request)
    await expect(readPaperSnapshot(signal)).resolves.toMatchObject({ account: null, meta: { policy: { makerFeeRate: 0.0002 } } })
    expect(request).toHaveBeenCalledExactlyOnceWith('api/paper/snapshot', { cache: 'no-store', signal })
  })

  it('创建发送唯一请求编号和十进制资金，成功回执不当成快照', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response('不是快照', { status: 201 })))
    vi.stubGlobal('fetch', request)
    await expect(createPaperAccount(draft, signal)).resolves.toBeUndefined()
    await expect(createPaperAccount(draft, signal)).resolves.toBeUndefined()
    await expect(createPaperAccount({ ...draft, asset: 'USDC' }, signal)).resolves.toBeUndefined()
    const first = request.mock.calls[0]
    const second = request.mock.calls[1]
    expect(first?.[0]).toBe('api/paper/commands')
    expect(first?.[1]).toMatchObject({ method: 'POST', cache: 'no-store', signal, headers: { 'content-type': 'application/json' } })
    const body: unknown = JSON.parse(first?.[1]?.body as string)
    const nextBody: unknown = JSON.parse(request.mock.calls[2]?.[1]?.body as string)
    expect(body).toMatchObject({ operation: 'create-account', name: '练习账户', initialCapital: '10000', asset: 'USDT' })
    expect(body).toHaveProperty('requestId', expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/))
    expect(nextBody).toMatchObject({ asset: 'USDC' })
    expect(first?.[1]?.body).not.toBe(second?.[1]?.body)
  })

  it.each([[1e-7, '0.0000001'], [1.25e-7, '0.000000125'], [1e21, '1000000000000000000000'], [1.25e21, '1250000000000000000000'], [123.5, '123.5']])(
    '创建资金展开指数表示：%s', async (initialCapital, expected) => {
      const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
      vi.stubGlobal('fetch', request)
      await createPaperAccount({ ...draft, initialCapital }, signal)
      const body: unknown = JSON.parse(request.mock.calls[0]?.[1]?.body as string)
      expect(body).toMatchObject({ initialCapital: expected })
    },
  )

  it.each([readPaperSnapshot, (input: AbortSignal) => createPaperAccount(draft, input)])('保留服务返回的中文 HTTP 错误', async (operation) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: '账户已存在。' }, { status: 409 })))
    await expect(operation(signal)).rejects.toThrow('账户已存在。')
  })

  it.each([null, [], { error: 123 }, { error: '' }, { unrelated: '错误' }])('无可读错误时使用中文 HTTP 状态诊断：%j', async (body) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(body, { status: 503 }))))
    await expect(readPaperSnapshot(signal)).rejects.toThrow('模拟交易接口请求失败 (503)')
    await expect(createPaperAccount(draft, signal)).rejects.toThrow('模拟交易接口请求失败 (503)')
  })

  it('HTTP 错误正文不是 JSON 时仍保留状态码', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('服务不可用', { status: 502 })))
    await expect(readPaperSnapshot(signal)).rejects.toThrow('模拟交易接口请求失败 (502)')
  })
  it('读取成功但 JSON 格式无效时显示中文格式错误', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('无效 JSON')))
    await expect(readPaperSnapshot(signal)).rejects.toThrow('模拟交易响应格式错误')
  })
  it('拒绝格式损坏的成功快照', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...snapshot, meta: null })))
    await expect(readPaperSnapshot(signal)).rejects.toThrow('模拟交易响应格式错误')
  })
  it.each([readPaperSnapshot, (input: AbortSignal) => createPaperAccount(draft, input)])('保留网络异常与取消原因', async (operation) => {
    const networkError = new TypeError('网络断开')
    const aborted = new DOMException('已取消', 'AbortError')
    const request = vi.fn<typeof fetch>().mockRejectedValueOnce(networkError).mockRejectedValueOnce(aborted)
    vi.stubGlobal('fetch', request)
    await expect(operation(signal)).rejects.toBe(networkError)
    await expect(operation(signal)).rejects.toBe(aborted)
  })
  it.each([200, 503])('响应正文读取被取消时保留取消异常：HTTP %s', async (status) => {
    const controller = new AbortController()
    const aborted = new DOMException('已取消', 'AbortError')
    const response = new Response(null, { status })
    vi.spyOn(response, 'json').mockImplementation(() => { controller.abort(aborted); return Promise.reject(aborted) })
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
    await expect(readPaperSnapshot(controller.signal)).rejects.toBe(aborted)
  })
})
