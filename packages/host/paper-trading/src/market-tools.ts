/** 模拟交易智能体读取公开历史行情的工具注册。 */
import type { Context } from '@deepseek-ai/cordis'
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'
import { defineTool } from '@deepseek-ai/dsh-tools'

const TEXT = { type: 'string', required: true } as const
const INTEGER = { type: 'integer', required: true } as const
const NUMBER = { type: 'number', required: true } as const
const INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'] as const satisfies readonly CandleInterval[]
const INTERVAL = { ...TEXT, enum: INTERVALS, description: '币安原生K线周期；1M表示自然月。' } as const
const OUTPUT = {
  type: 'object', additionalProperties: false,
  properties: {
    symbol: TEXT, interval: INTERVAL, observedAt: INTEGER,
    sourceStatus: { ...TEXT, enum: ['disabled', 'loading', 'ready', 'stale', 'error'] },
    candles: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: {
        openTime: INTEGER, closeTime: INTEGER, open: NUMBER, high: NUMBER, low: NUMBER, close: NUMBER,
        volume: NUMBER, volumeAsset: TEXT, closed: { type: 'boolean', required: true },
      },
    } },
  },
} as const

/**
 * 注册供趋势分析使用的公开行情工具。
 * @param ctx - 已注入工具注册表、智能体注册表及公开行情服务的上下文。
 */
export function registerPaperMarketTools(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'paper_candles',
    description: '读取USDⓈ-M合约最近1至200根公开K线，按开盘时间升序返回。价格和成交量数字仅用于行情与趋势分析；实际下单数量和价格必须使用十进制字符串，并用paper_market读取当前盘口及交易规则。observedAt为本页采集时间，时间均为Unix毫秒；末根可能未收盘，closed仅在采集时间超过closeTime时为true。sourceStatus原样保留行情来源状态，stale、loading或error不能视为新鲜行情；空数组表示没有该段历史。此工具只读公开行情，不创建账户或提交订单。',
    parameters: {
      symbol: { ...TEXT, description: '1至80位大写字母、数字或下划线的完整合约代码，例如BTCUSDT。' },
      interval: INTERVAL,
      limit: { ...INTEGER, description: '必填，本页最多返回的K线数量，1至200。' },
    },
    output: {
      schema: OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const extra = Object.keys(args).find(key => !['symbol', 'interval', 'limit'].includes(key))
      if (extra !== undefined) throw new Error(`模拟交易工具不支持参数：${extra}。`)
      if (!/^[A-Z0-9_]{1,80}$/.test(args.symbol)) throw new Error('symbol必须为1至80位大写字母、数字或下划线。')
      if (args.limit < 1 || args.limit > 200) throw new Error('limit必须为1至200的整数。')
      const agent = exec.agent
      if (agent === undefined || ctx.agents.get(agent.id) !== agent) throw new Error('模拟交易工具需要当前已注册的真实智能体。')
      const page = await ctx.tradingMarket.candles({ product: 'usdm', ...args }, exec.signal)
      return {
        symbol: page.symbol, interval: page.interval, observedAt: page.updatedAt, sourceStatus: page.source.status,
        candles: page.candles.slice(-args.limit).map(candle => ({
          openTime: candle.openTime, closeTime: candle.closeTime,
          open: candle.open, high: candle.high, low: candle.low, close: candle.close,
          volume: candle.volume.value, volumeAsset: candle.volume.unit, closed: page.updatedAt > candle.closeTime,
        })),
      }
    },
    presentCall: args => ({ card: 'generic', title: '读取公开合约K线', kind: 'read', rawInput: args }),
  }))
}
