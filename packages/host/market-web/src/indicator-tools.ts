/** 智能体只读指标插件；共享目录和纯计算引擎，不持有账户或图表状态。 */
import { Buffer } from 'node:buffer'
import type { Context } from '@deepseek-ai/cordis'
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'
import z from '@deepseek-ai/schemastery'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { loadIndicatorQueryFrame, type IndicatorQueryDataConfig } from './indicator-query-data.ts'
import { projectIndicatorQueryResult } from './indicator-query-project.ts'
import { INDICATOR_QUERY_SCHEMA } from './indicator-query-schema.ts'
import type { IndicatorQueryBundle } from './indicator-query-types.ts'
import { createIndicatorInstance, indicatorDefinitions } from './indicators/catalog.ts'
import { createIndicatorEngine } from './indicators/engine.ts'
import { resolveIndicatorInstance } from './indicators/parameters.ts'
import type { IndicatorFrame, IndicatorInstance, IndicatorKind } from './indicators/types.ts'

/** 原生只读指标工具插件名。 */
export const name = 'paper-indicator-tools'
/** 工具注册、可信智能体身份和共享公开行情。 */
export const inject = ['tools', 'agents', 'tradingMarket']

/** 所有查询与响应资源均由部署配置显式指定。 */
export interface Config extends IndicatorQueryDataConfig {
  /** 单次查询允许的不同指标数量。 */
  readonly maxIndicators: number
  /** 每条曲线或每类事件最多返回的最近样本数。 */
  readonly maxSamples: number
  /** 完整JSON文本content的UTF8字节上限。 */
  readonly maxResponseBytes: number
  /** 从数据装配至计算结束的协作取消时限。 */
  readonly requestTimeoutMs: number
}

const positiveInteger = () => z.number().step(1).min(1).max(2_147_483_647).required()

/** 插件激活前校验显式配置；不注入部署默认值。 */
export const Config: z<Config> = z.object({
  inputCandles: positiveInteger(), maxCandles: positiveInteger(), warmupCandles: positiveInteger(), maxRegions: positiveInteger(),
  analytics: z.object({ maxTrades: positiveInteger(), maxTradePages: positiveInteger(),
    maxTradeWindowMs: positiveInteger(), maxCells: positiveInteger() }).required(),
  maxIndicators: positiveInteger(), maxSamples: positiveInteger(), maxResponseBytes: positiveInteger(), requestTimeoutMs: positiveInteger(),
})

const TEXT = { type: 'string', required: true } as const
const INTEGER = { type: 'integer', required: true } as const
const INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'] as const satisfies readonly CandleInterval[]
const PARAMETER = { type: 'object', additionalProperties: false, properties: {
  name: TEXT, value: { oneOf: [{ type: 'number' }, { type: 'string' }], required: true },
} } as const
const CATALOG_SCHEMA = { type: 'object', additionalProperties: false, properties: {
  entries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    id: TEXT, name: TEXT, category: { ...TEXT, enum: ['classic', 'featured'] },
    availability: { ...TEXT, enum: ['available', 'pending'] },
    reason: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    parameters: { type: 'array', required: true, items: PARAMETER },
  } } },
} } as const
const DEPTH_KINDS = new Set<IndicatorKind>(['large-orders', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions'])

function sourceIntervals(instance: IndicatorInstance): readonly CandleInterval[] {
  if (instance.kind === 'previous-levels' || instance.kind === 'higher-candles' || instance.kind === 'pivots' || instance.kind === 'key-levels') {
    return [instance.parameters.period]
  }
  if (instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend') return [instance.parameters.timeframe]
  if (instance.kind === 'multi-timeframe-structure') {
    return [instance.parameters.period1, instance.parameters.period2, instance.parameters.period3]
  }
  return []
}

function observedFrame(frame: IndicatorFrame, instance: IndicatorInstance): IndicatorFrame {
  const intervals = sourceIntervals(instance)
  const now = DEPTH_KINDS.has(instance.kind)
    ? frame.supplemental?.depth?.data?.snapshots.reduce((time, snapshot) => Math.max(time, snapshot.observedAt), frame.now) ?? frame.now
    : instance.kind === 'max-pain' ? Math.max(frame.now, frame.supplemental?.options?.data?.observedAt ?? frame.now)
      : instance.kind === 'spot-net-inflow' ? Math.min(frame.now, frame.supplemental?.spot?.data?.updatedAt ?? frame.now)
        : frame.sources.filter(source => intervals.includes(source.interval))
          .reduce((time, source) => Math.min(time, source.observedAt ?? time), frame.now)
  return now === frame.now ? frame : { ...frame, now }
}

function exactKeys(value: object, keys: readonly string[]): void {
  const extra = Object.keys(value).find(key => !keys.includes(key))
  if (extra !== undefined) throw new Error(`指标工具不支持参数：${extra}。`)
}

function authenticAgent(ctx: Context, exec: ToolRunContext): void {
  if (exec.agent === undefined || ctx.agents.get(exec.agent.id) !== exec.agent) {
    throw new Error('指标工具需要当前已注册的真实智能体。')
  }
}

function boundedValue<Value>(value: Value, maxBytes: number): Value {
  const content = [{ type: 'text', text: JSON.stringify(value) }]
  if (Buffer.byteLength(JSON.stringify(content), 'utf8') > maxBytes) {
    throw new Error('指标响应超过maxResponseBytes，请减少指标数量或limit；目录查询可缩小category或availability筛选。')
  }
  return value
}

function resolveInstances(
  requests: readonly { id: string; parameters?: readonly { name: string; value: number | string }[] }[], maxIndicators: number,
): IndicatorInstance[] {
  if (requests.length < 1 || requests.length > maxIndicators) throw new Error(`indicators数量必须为1至${maxIndicators}。`)
  const ids = new Set<string>()
  const kinds = new Set<string>()
  return requests.map((request) => {
    if (ids.has(request.id)) throw new Error(`指标ID不得重复：${request.id}。`)
    ids.add(request.id)
    const names = new Set<string>()
    for (const parameter of request.parameters ?? []) {
      if (names.has(parameter.name)) throw new Error(`指标${request.id}的参数不得重复：${parameter.name}。`)
      names.add(parameter.name)
    }
    let instance: IndicatorInstance
    try {
      instance = resolveIndicatorInstance(request.id, request.parameters === undefined ? undefined
        : Object.fromEntries(request.parameters.map(parameter => [parameter.name, parameter.value])))
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`指标${request.id}无法查询：${detail} 请使用paper_indicator_catalog查看可用ID及参数。`, { cause })
    }
    if (kinds.has(instance.kind)) throw new Error(`一次查询不得重复计算同类指标：${instance.kind}。`)
    kinds.add(instance.kind)
    return instance
  })
}

/**
 * 注册公开指标目录和一次性指标查询；卸载先移除工具，再中止并等待在途装配。
 * @param ctx - 已注入工具、智能体及公开行情服务的上下文。
 * @param config - 显式查询、计算、响应与取消资源上限。
 */
export function apply(ctx: Context, config: Config): void {
  if (config.inputCandles > config.maxCandles) throw new Error('inputCandles不得超过maxCandles。')
  const lifetime = new AbortController()
  const pending = new Set<Promise<IndicatorQueryBundle>>()
  ctx.effect(() => {
    const removeCatalog = ctx.tools.register(defineTool({
      name: 'paper_indicator_catalog',
      description: '查询USDⓈ-M公开指标目录及默认参数。category按经典或特色筛选，availability按可用或待接入筛选；pending条目保留未开放原因且不能用于paper_indicators。参数值为数字或枚举字符串。此工具只读，不创建账户或提交订单。',
      parameters: { category: { ...TEXT, enum: ['all', 'classic', 'featured'] }, availability: { ...TEXT, enum: ['all', 'available', 'pending'] } },
      output: { schema: CATALOG_SCHEMA, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute(args, exec) {
        exactKeys(args, ['category', 'availability'])
        authenticAgent(ctx, exec)
        lifetime.signal.throwIfAborted()
        exec.signal.throwIfAborted()
        const entries = indicatorDefinitions.filter(definition => (args.category === 'all' || definition.category === args.category)
          && (args.availability === 'all' || (definition.availability === 'available' ? 'available' : 'pending') === args.availability))
          .map(definition => ({ id: definition.id, name: definition.name, category: definition.category,
            availability: definition.availability === 'available' ? 'available' as const : 'pending' as const, reason: definition.reason,
            parameters: definition.kind === null || definition.availability !== 'available' ? []
              : Object.entries(createIndicatorInstance(definition.kind).parameters).map(([name, value]) => ({ name, value })) }))
        return Promise.resolve(boundedValue({ entries }, config.maxResponseBytes))
      },
      presentCall: args => ({ card: 'generic', title: '查询公开指标目录', kind: 'read', rawInput: args }),
    }))
    const removeQuery = ctx.tools.register(defineTool({
      name: 'paper_indicators',
      description: `计算USDⓈ-M完整合约代码的公开指标；先用paper_indicator_catalog确认可用ID及默认参数。每次选择1至${config.maxIndicators}个不同指标，limit为1至${config.maxSamples}且分别裁剪每条曲线和每类事件。parameters可覆盖部分默认值，重复或未声明参数会失败。closedOnly为true时仅使用已收盘基础K线并返回已确认事件；confirmedAt为形成时刻，candleClosed为目标基础柱的收盘状态，无对应柱时为null。historyStart和inputCandles描述本次实际历史覆盖；warming、loading、unavailable和error均不能视为有效就绪信号，sourceStatus保留真实来源状态。数值仅用于行情分析，不用于精确下单。本工具只读公开行情，不创建账户、不提交订单。`,
      parameters: {
        symbol: { ...TEXT, description: '1至80位大写字母、数字或下划线的完整USDⓈ-M合约代码，例如BTCUSDT。' },
        interval: { ...TEXT, enum: INTERVALS, description: '币安原生K线周期；1M表示自然月。' },
        indicators: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          id: TEXT, parameters: { type: 'array', items: PARAMETER },
        } } },
        limit: { ...INTEGER, description: `每条曲线或每类事件最多返回的最近样本数，1至${config.maxSamples}。` },
        closedOnly: { type: 'boolean', required: true },
      },
      output: { schema: INDICATOR_QUERY_SCHEMA, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        exactKeys(args, ['symbol', 'interval', 'indicators', 'limit', 'closedOnly'])
        if (!/^[A-Z0-9_]{1,80}(?![\s\S])/.test(args.symbol)) throw new Error('symbol必须为1至80位大写字母、数字或下划线。')
        if (args.limit < 1 || args.limit > config.maxSamples) throw new Error(`limit必须为1至${config.maxSamples}的整数。`)
        const instances = resolveInstances(args.indicators, config.maxIndicators)
        authenticAgent(ctx, exec)
        const timeout = new AbortController()
        const active = AbortSignal.any([exec.signal, lifetime.signal, timeout.signal])
        active.throwIfAborted()
        const timer = setTimeout(() => { timeout.abort(new Error('指标查询超时，请减少指标数量或查询范围。')) }, config.requestTimeoutMs)
        timer.unref()
        const task = (async (): Promise<IndicatorQueryBundle> => {
          const engine = createIndicatorEngine(config)
          try {
            const frame = await loadIndicatorQueryFrame(ctx.tradingMarket,
              { symbol: args.symbol, interval: args.interval, closedOnly: args.closedOnly }, instances, config, active)
            active.throwIfAborted()
            const value: IndicatorQueryBundle = { symbol: frame.market.symbol, product: 'usdm', interval: frame.market.interval,
              observedAt: frame.now, sourceStatus: frame.market.source.status, sourceError: frame.market.source.error,
              historyStart: [...frame.history, ...frame.market.candles].reduce<number | null>((first, candle) =>
                first === null ? candle.openTime : Math.min(first, candle.openTime), null),
              inputCandles: frame.history.length + frame.market.candles.length, closedOnly: args.closedOnly,
              indicators: instances.flatMap((instance) => {
                const observed = observedFrame(frame, instance)
                return engine.calculate(observed, [instance]).map(result =>
                  projectIndicatorQueryResult(result, instance, observed, args.limit, args.closedOnly))
              }) }
            active.throwIfAborted()
            return boundedValue(value, config.maxResponseBytes)
          } finally {
            engine.dispose()
            clearTimeout(timer)
          }
        })()
        pending.add(task)
        try { return await task } finally { pending.delete(task) }
      },
      presentCall: args => ({ card: 'generic', title: '读取公开合约指标', kind: 'read', rawInput: args }),
    }))
    return async () => {
      removeCatalog()
      removeQuery()
      lifetime.abort(new Error('指标工具已卸载。'))
      await Promise.allSettled([...pending])
    }
  }, 'paper-indicator-tools: 移除工具并等待查询结束')
}
