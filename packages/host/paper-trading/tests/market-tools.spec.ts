/** K线工具通过真实工具运行时验证参数、身份、源状态、输出及卸载。 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CandleInterval, CandleRequest, MarketCandle, MarketCandles, MarketContractId } from '@deepseek-ai/dsh-host-market-binance'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPaperMarketTools } from '../src/market-tools.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const intervals: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']
const args = { symbol: 'BTCUSDT', interval: '1m', limit: 2 }
const candle: MarketCandle = {
  openTime: 0, closeTime: 59_999, open: 100, high: 120, low: 90, close: 110,
  volume: { value: 2, unit: 'BTC', kind: 'base-asset' },
  quoteVolume: { value: 210, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
}
const market: MarketCandles = {
  product: 'usdm', symbol: 'BTCUSDT', interval: '1m', updatedAt: 90_000,
  source: { product: 'usdm', name: '币安 USDⓈ-M 合约', status: 'ready', lastSuccessfulAt: 80_000, error: null },
  contract: { id: brandString<MarketContractId>('usdm:BTCUSDT'), product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
    baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: null, labels: [], ticker: null },
  candles: [candle, { ...candle, openTime: 60_000, closeTime: 119_999, close: 115 }],
}

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const candles = vi.fn((_request: CandleRequest, _signal: AbortSignal): Promise<MarketCandles> => Promise.resolve(market))
  ctx.provide('tradingMarket', { candles })
  const fiber = await ctx.plugin({ name: 'paper-market-test', inject: ['tools', 'agents', 'tradingMarket'], apply: registerPaperMarketTools })
  const session = Session.create(SessionId('candle-agent'))
  const agent: Agent = {
    id: session.id, session, ctx: ctx.extend(), options: {}, status: 'idle', inbox: unsupportedInbox(),
    send() {}, followup() {}, steer() {}, inject() {}, cancel() {}, whenIdle: async () => {},
    runMaintenance: operation => operation(new AbortController().signal),
  }
  const unregister = ctx.agents.register(agent)
  const signal = new AbortController().signal
  const call = (parameters: unknown = args, caller: Agent | null = agent) => ctx.tools.execute({
    name: 'paper_candles', arguments: parameters, callId: ToolCallId('candles-call'), signal,
    ...caller === null ? {} : { agent: caller },
  })
  return { ctx, candles, fiber, agent, unregister, signal, call }
}

describe('公开K线分析工具', () => {
  it('返回精简升序数字行情，已收盘与正在形成的K线有不同标记', async () => {
    const { call, candles, signal } = await setup()
    const result = await call()
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(JSON.stringify(result.content))
    expect(result.value).toEqual({ symbol: 'BTCUSDT', interval: '1m', observedAt: 90_000, sourceStatus: 'ready', candles: [
      { openTime: 0, closeTime: 59_999, open: 100, high: 120, low: 90, close: 110, volume: 2, volumeAsset: 'BTC', closed: true },
      { openTime: 60_000, closeTime: 119_999, open: 100, high: 120, low: 90, close: 115, volume: 2, volumeAsset: 'BTC', closed: false },
    ] })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.value) }])
    expect(candles).toHaveBeenCalledExactlyOnceWith({ product: 'usdm', ...args }, signal)
  })

  it.each(intervals)('支持现有原生周期%s', async (interval) => {
    const { call, candles } = await setup()
    candles.mockResolvedValueOnce({ ...market, interval })
    expect((await call({ ...args, interval })).isError).toBe(false)
    expect(candles.mock.calls[0]?.[0]).toEqual({ product: 'usdm', ...args, interval })
  })

  it.each([0, 201, 1.5, '2', null, undefined])('请求前拒绝非法或缺失limit：%j', async (limit) => {
    const { call, candles } = await setup()
    const parameters = limit === undefined ? { symbol: args.symbol, interval: args.interval } : { ...args, limit }
    expect((await call(parameters)).isError).toBe(true)
    expect(candles).not.toHaveBeenCalled()
  })

  it.each(['', '1s', '2m', '1H', '1m\n'])('请求前拒绝非法周期：%j', async (interval) => {
    const { call, candles } = await setup()
    expect((await call({ ...args, interval })).isError).toBe(true)
    expect(candles).not.toHaveBeenCalled()
  })

  it.each(['', 'btcusdt', 'X'.repeat(81), 'BTCUSDT\n'])('请求前拒绝非法合约代码：%j', async (symbol) => {
    const { call, candles } = await setup()
    expect((await call({ ...args, symbol })).isError).toBe(true)
    expect(candles).not.toHaveBeenCalled()
  })

  it.each([String.fromCharCode(10), String.fromCharCode(13, 10)])('请求前拒绝合约代码尾随真实换行：%j', async (newline) => {
    const { call, candles } = await setup()
    const result = await call({ ...args, symbol: args.symbol + newline })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('symbol必须')
    expect(candles).not.toHaveBeenCalled()
  })

  it.each(['actor', 'agentId', 'sessionId', 'product', 'endTime', 'extra'])('拒绝额外参数%s', async (key) => {
    const { call, candles } = await setup()
    const result = await call({ ...args, [key]: 'forged' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('不支持参数')
    expect(candles).not.toHaveBeenCalled()
  })

  it('拒绝无智能体、同编号冒充对象及已注销智能体', async () => {
    const { call, candles, agent, unregister } = await setup()
    for (const caller of [null, { ...agent }]) {
      const result = await call(args, caller)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('当前已注册的真实智能体')
    }
    await unregister()
    expect((await call(args, agent)).isError).toBe(true)
    expect(candles).not.toHaveBeenCalled()
  })

  it.each(['disabled', 'loading', 'ready', 'stale', 'error'] as const)('空历史保持来源状态%s与采集时间', async (status) => {
    const { call, candles } = await setup()
    candles.mockResolvedValueOnce({ ...market, candles: [], updatedAt: 1000, source: { ...market.source, status } })
    const result = await call()
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(JSON.stringify(result.content))
    expect(result.value).toEqual({ symbol: 'BTCUSDT', interval: '1m', observedAt: 1000, sourceStatus: status, candles: [] })
  })

  it('过期数据保留旧采集时间，收盘判断不会使用当前时钟补全末根', async () => {
    const { call, candles } = await setup()
    candles.mockResolvedValueOnce({ ...market, updatedAt: 59_999, source: { ...market.source, status: 'stale', error: '刷新失败' } })
    const result = await call()
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(JSON.stringify(result.content))
    expect(result.value).toMatchObject({ observedAt: 59_999, sourceStatus: 'stale', candles: [{ closed: false }, { closed: false }] })
  })

  it('完整结果不超过请求的K线数量，保留最近记录', async () => {
    const { call } = await setup()
    const result = await call({ ...args, limit: 1 })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error(JSON.stringify(result.content))
    expect(result.value).toMatchObject({ candles: [{ openTime: 60_000 }] })
  })

  it('行情失败保留错误，调用取消传递到公开行情服务', async () => {
    const { ctx, call, candles, agent } = await setup()
    candles.mockRejectedValueOnce(new Error('K线请求失败：来源暂不可用。'))
    const failed = await call()
    expect(failed.isError).toBe(true)
    expect(failed.content).toEqual([{ type: 'text', text: 'Error: K线请求失败：来源暂不可用。' }])
    const controller = new AbortController()
    candles.mockImplementationOnce((_request, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('K线读取已取消。')) }, { once: true })
      controller.abort()
    }))
    const cancelled = await ctx.tools.execute({ name: 'paper_candles', arguments: args, callId: ToolCallId('cancelled'), agent, signal: controller.signal })
    expect(cancelled.isError).toBe(true)
    expect(candles.mock.calls[1]?.[1]).toBe(controller.signal)
  })

  it('提供可重放中文卡片及封闭输出schema，卸载后移除工具', async () => {
    const { ctx, fiber, call } = await setup()
    const tool = ctx.tools.get('paper_candles')
    expect(tool).toBeDefined()
    expect(tool?.description).toContain('十进制字符串')
    expect(tool?.description).toContain('未收盘')
    expect(tool?.description).toContain('paper_market')
    expect(tool?.presentCall?.(args)).toEqual({ card: 'generic', title: '读取公开合约K线', kind: 'read', rawInput: args })
    expect(tool?.presentCall?.(null)).toBeUndefined()
    expect(tool?.output.schema).toMatchObject({ type: 'object', additionalProperties: false,
      properties: { candles: { type: 'array', items: { type: 'object', additionalProperties: false } } } })
    const result = await call()
    expect(result.content).toMatchInlineSnapshot(`
      [
        {
          "text": "{"symbol":"BTCUSDT","interval":"1m","observedAt":90000,"sourceStatus":"ready","candles":[{"openTime":0,"closeTime":59999,"open":100,"high":120,"low":90,"close":110,"volume":2,"volumeAsset":"BTC","closed":true},{"openTime":60000,"closeTime":119999,"open":100,"high":120,"low":90,"close":115,"volume":2,"volumeAsset":"BTC","closed":false}]}",
          "type": "text",
        },
      ]
    `)
    await fiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
  })
})
