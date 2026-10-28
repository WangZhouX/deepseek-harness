/** 模拟交易工具消费共享账本，调用身份由工具运行时提供。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuoteLevel } from '@deepseek-ai/dsh-host-market-binance'
import { defineTool, type InferValue, type ParameterSchemaSpec, type ToolExecution, type ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import { PAPER_RECORDS_PAGE_LIMIT } from './index.ts'
import { registerPaperMarketTools } from './market-tools.ts'
import { registerDecisionTools } from './decision-tools.ts'
import type { PaperActor, PaperActorId, PaperRecordId, PaperRequestId } from './types.ts'

/** 模拟交易工具插件名。 */
export const name = 'paper-trading-tools'
/** 工具注册、真实调用身份、共享账本及公开报价。 */
export const inject = ['tools', 'agents', 'paperTrading', 'tradingMarket']

const TEXT = { type: 'string', required: true } as const
const DECIMAL = { ...TEXT, description: '普通十进制字符串，保留原始精度，不使用科学计数法。' } as const
const INTEGER = { type: 'integer', required: true } as const
const NULLABLE_DECIMAL = { oneOf: [{ type: 'string', description: DECIMAL.description }, { type: 'null' }], required: true } as const
const SIDE = { ...TEXT, enum: ['long', 'short'] } as const
const PRODUCT = { ...TEXT, const: 'usdm' } as const
const SYMBOL = { ...TEXT, description: '1至80位大写字母、数字或下划线的完整合约代码，例如BTCUSDT。' } as const
const REQUEST_ID = { ...TEXT, description: '1至128位ASCII字母、数字或._:-组成的唯一幂等编号；同请求重试保留原值。' } as const
const RECORD_ID = { ...TEXT, description: '查询工具返回的记录编号，1至128位ASCII字母、数字或._:-。' } as const

/** 保留属性字面量类型的封闭输出对象。 */
function objectSchema<const P extends ParameterSchemaSpec>(properties: P) {
  return { type: 'object', additionalProperties: false, properties } as const
}

const QUOTE_LEVEL = objectSchema({ price: DECIMAL, quantity: DECIMAL })
/** 只向模型公开合约信息、最优双侧报价和完整交易规则，省略全量盘口。 */
export const QUOTE_SCHEMA = objectSchema({
  symbol: TEXT, baseAsset: TEXT, quoteAsset: TEXT, marginAsset: TEXT, contractType: TEXT,
  status: { ...TEXT, const: 'TRADING' }, observedAt: INTEGER, exchangeTime: INTEGER, markPrice: DECIMAL,
  bestBid: { ...QUOTE_LEVEL, required: true }, bestAsk: { ...QUOTE_LEVEL, required: true },
  rules: { ...objectSchema({
    priceTick: DECIMAL, minPrice: DECIMAL, maxPrice: DECIMAL,
    quantityStep: DECIMAL, minQuantity: DECIMAL, maxQuantity: DECIMAL,
    marketQuantityStep: DECIMAL, marketMinQuantity: DECIMAL, marketMaxQuantity: DECIMAL, minNotional: DECIMAL,
  }), required: true },
})

const ACTOR = objectSchema({
  kind: { ...TEXT, enum: ['human', 'agent'] }, id: TEXT, name: TEXT,
  agentId: { type: 'string' }, sessionId: { type: 'string' }, callId: { type: 'string' }, rootCallId: { type: 'string' },
})
const ACCOUNT = objectSchema({
  name: TEXT, asset: { ...TEXT, enum: ['USDT', 'USDC'] }, initialCapital: DECIMAL,
  balance: DECIMAL, equity: DECIMAL, available: DECIMAL, margin: DECIMAL, frozen: DECIMAL,
  unrealizedPnl: DECIMAL, realizedPnl: DECIMAL, fees: DECIMAL, funding: DECIMAL,
})
const POSITION = objectSchema({
  id: TEXT, product: PRODUCT, symbol: TEXT, side: SIDE, quantity: DECIMAL, entryPrice: DECIMAL,
  markPrice: DECIMAL, unrealizedPnl: DECIMAL, margin: DECIMAL, leverage: INTEGER, openedAt: INTEGER,
  actor: { ...ACTOR, required: true }, takeProfit: NULLABLE_DECIMAL, stopLoss: NULLABLE_DECIMAL,
  quantityAsset: TEXT, priceAsset: TEXT, marginAsset: TEXT, pnlAsset: TEXT,
})
const ORDER = objectSchema({
  id: TEXT, product: PRODUCT, symbol: TEXT, side: SIDE, type: { ...TEXT, enum: ['market', 'limit'] },
  price: NULLABLE_DECIMAL, quantity: DECIMAL, filled: DECIMAL, quantityAsset: TEXT,
  status: { ...TEXT, enum: ['new', 'filled', 'cancelled'] }, createdAt: INTEGER,
  actor: { ...ACTOR, required: true }, priceAsset: TEXT, effect: { ...TEXT, enum: ['open', 'close'] },
})
const TRADE = objectSchema({
  id: TEXT, orderId: TEXT, product: PRODUCT, symbol: TEXT, side: SIDE,
  price: DECIMAL, quantity: DECIMAL, amount: DECIMAL, fee: DECIMAL, occurredAt: INTEGER,
  actor: { ...ACTOR, required: true }, quantityAsset: TEXT, priceAsset: TEXT, amountAsset: TEXT, feeAsset: TEXT,
  effect: { ...TEXT, enum: ['open', 'close'] },
})
const LEDGER = objectSchema({
  id: TEXT, type: { ...TEXT, enum: ['initial', 'realized', 'fee'] }, asset: TEXT,
  amount: DECIMAL, balance: DECIMAL, occurredAt: INTEGER, reference: TEXT,
})
const RISK = objectSchema({
  id: TEXT, severity: { ...TEXT, enum: ['info', 'warning', 'critical'] },
  symbol: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true }, condition: TEXT, result: TEXT,
  occurredAt: INTEGER, actor: { ...ACTOR, required: true },
})
const EQUITY = objectSchema({ time: INTEGER, value: DECIMAL })
const STATISTICS = objectSchema({
  netPnl: DECIMAL, returnPercent: DECIMAL, maxDrawdownPercent: DECIMAL, winRatePercent: DECIMAL,
  closedTrades: INTEGER, profitFactor: NULLABLE_DECIMAL,
  contracts: { type: 'array', required: true, items: objectSchema({ symbol: TEXT, pnl: DECIMAL, trades: INTEGER }) },
})
const ACCOUNT_VIEW = objectSchema({
  account: { oneOf: [ACCOUNT, { type: 'null' }], required: true },
  positions: { type: 'array', required: true, items: POSITION },
  orders: { type: 'array', required: true, items: ORDER },
  statistics: { oneOf: [STATISTICS, { type: 'null' }], required: true },
  meta: { ...objectSchema({
    revision: INTEGER, asOf: INTEGER, pricingStatus: { ...TEXT, enum: ['empty', 'fresh', 'stale'] },
    historyLimit: INTEGER, historyTruncated: { type: 'boolean', required: true },
    policy: { ...objectSchema({
      makerFeeRate: DECIMAL, takerFeeRate: DECIMAL, maxLeverage: INTEGER,
      marginModel: { ...TEXT, const: 'simplified-cross' },
      fundingSettlement: { type: 'boolean', required: true, const: false },
      liquidation: { type: 'boolean', required: true, const: false },
      limitFillModel: { ...TEXT, const: 'sampled-crossing' },
    }), required: true },
  }), required: true },
})
const RECEIPT = objectSchema({
  operation: { ...TEXT, enum: ['create-account', 'place-order', 'close-position', 'cancel-order'] },
  requestId: TEXT, recordId: TEXT, revision: INTEGER, status: { ...TEXT, enum: ['created', 'filled', 'new', 'cancelled'] },
  replayed: { type: 'boolean', required: true },
})
const RECORDS = objectSchema({
  kind: { ...TEXT, enum: ['orders', 'trades', 'ledger', 'risk', 'equity'] },
  records: { type: 'array', required: true, items: { oneOf: [ORDER, TRADE, LEDGER, RISK, EQUITY] } },
  nextCursor: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true }, revision: INTEGER,
})

/** 模型只接收经过输出schema校验的结构化JSON。 */
function output<const O extends ValueSchemaSpec>(schema: O) {
  return { schema, render: (_args: unknown, value: InferValue<O>) => [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

/** 在开放参数根拒绝未声明字段，来源只能由工具运行时提供。 */
function exactArguments(args: object, names: readonly string[]): void {
  const unknown = Object.keys(args).find(key => !names.includes(key))
  if (unknown !== undefined) throw new Error(`模拟交易工具不支持参数：${unknown}。`)
}

/** 校验跨工具复用的ASCII操作或记录编号。 */
function identifier(value: string, name: string): void {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(value)) throw new Error(`${name}必须为1至128位ASCII字母、数字或._:-。`)
}

/** 正十进制文本必须有非零数字，避免浮点转换与科学计数法。 */
function positiveDecimal(value: string, name: string): void {
  if (value.length > 80 || !/^\d+(?:\.\d+)?$/.test(value) || !/[1-9]/.test(value)) {
    throw new Error(`${name}必须为不超过80字符的正普通十进制字符串。`)
  }
}

/** 捕获当前注册的真实Agent，拒绝模型参数、过期引用或同编号对象冒充。 */
function actorFor(ctx: Context, exec: ToolExecution): PaperActor {
  const agent = exec.agent
  if (agent === undefined || ctx.agents.get(agent.id) !== agent) throw new Error('模拟交易工具需要当前已注册的真实智能体。')
  return {
    kind: 'agent', id: brandString<PaperActorId>(`agent:${agent.id}`), name: agent.id,
    agentId: agent.id, sessionId: agent.session.id, callId: exec.callId, rootCallId: exec.rootCallId,
  }
}

/**
 * 注册共享模拟交易工具。
 * @param ctx - 工具及账本服务所在的插件上下文。
 */
export function apply(ctx: Context): void {
  registerPaperMarketTools(ctx)
  registerDecisionTools(ctx)
  ctx.tools.register(defineTool({
    name: 'paper_market',
    description: '读取USDⓈ-M合约的当前公开执行报价：标记价格、最优买卖价与数量、报价时间和完整价格数量规则。下单前结合paper_account检查资金、杠杆与交易限制；数量按基础资产计，金额保留普通十进制字符串。此工具仅查询公开行情，不创建账户或提交订单；结果省略全量深度。',
    parameters: { symbol: SYMBOL }, output: output(QUOTE_SCHEMA),
    async execute(args, exec) {
      exactArguments(args, ['symbol'])
      if (!/^[A-Z0-9_]{1,80}$/.test(args.symbol)) throw new Error('symbol必须为1至80位大写字母、数字或下划线。')
      actorFor(ctx, exec)
      const quote = await ctx.tradingMarket.executionQuote({ symbol: args.symbol }, exec.signal)
      // 公开报价服务已验证双侧非空，并按最优价排序。
      const bestBid = quote.bids[0] as ExecutionQuoteLevel
      const bestAsk = quote.asks[0] as ExecutionQuoteLevel
      return { symbol: quote.symbol, baseAsset: quote.baseAsset, quoteAsset: quote.quoteAsset, marginAsset: quote.marginAsset,
        contractType: quote.contractType, status: quote.status, observedAt: quote.observedAt, exchangeTime: quote.exchangeTime,
        markPrice: quote.markPrice, bestBid: { price: bestBid.price, quantity: bestBid.quantity },
        bestAsk: { price: bestAsk.price, quantity: bestAsk.quantity }, rules: quote.rules }
    },
    presentCall: args => ({ card: 'generic', title: '读取公开合约报价', kind: 'read', rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_account',
    description: '读取所有智能体与独立交易网页共用的模拟账户、全部持仓、未成交委托、统计和规则状态。金额与数量均为十进制字符串；历史通过paper_records分页读取。查看meta中的定价状态及规则限制。账户为空时请用户在网页创建账户。此工具不会创建账户或连接真实交易账户。',
    parameters: {}, output: output(ACCOUNT_VIEW),
    async execute(args, exec) {
      exactArguments(args, [])
      actorFor(ctx, exec)
      const value = await ctx.paperTrading.snapshot(exec.signal)
      return { account: value.account, positions: [...value.positions], orders: value.orders.filter(order => order.status === 'new'),
        meta: value.meta,
        statistics: value.statistics === null ? null : { ...value.statistics, contracts: [...value.statistics.contracts] } }
    },
    presentCall: () => ({ card: 'generic', title: '读取模拟账户', kind: 'read' }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_order',
    description: '在共享模拟账户开仓或同向加仓，仅支持USDⓈ-M永续合约；不发送真实订单。使用真实公开盘口和服务配置的简化保证金规则，先读取paper_account检查资金及规则。市价单省略price，限价单必须提供price；数量和价格为正十进制字符串。相同requestId与相同请求重试返回原回执，改变请求必须更换requestId。',
    parameters: {
      requestId: REQUEST_ID, product: PRODUCT,
      symbol: SYMBOL, side: SIDE,
      type: { ...TEXT, enum: ['market', 'limit'] },
      quantity: { ...DECIMAL, description: '正普通十进制数量，最多80字符，不使用科学计数法。' },
      leverage: { ...INTEGER, description: '1至125的整数杠杆，同时不超过账户规则中的maxLeverage。' },
      price: { type: 'string', description: '限价单的正普通十进制价格，最多80字符；市价单不得提供。' },
    }, output: output(RECEIPT),
    execute(args, exec) {
      exactArguments(args, ['requestId', 'product', 'symbol', 'side', 'type', 'quantity', 'leverage', 'price'])
      identifier(args.requestId, 'requestId')
      positiveDecimal(args.quantity, 'quantity')
      if (!/^[A-Z0-9_]{1,80}$/.test(args.symbol)) throw new Error('symbol必须为1至80位大写字母、数字或下划线。')
      if (args.leverage < 1 || args.leverage > 125) throw new Error('leverage必须为1至125的整数。')
      if (args.type === 'limit') {
        if (args.price === undefined) throw new Error('限价委托必须提供price。')
        positiveDecimal(args.price, 'price')
      } else if (args.price !== undefined) throw new Error('市价委托不得提供price。')
      const actor = actorFor(ctx, exec)
      return ctx.paperTrading.execute({ operation: 'place-order', ...args, requestId: brandString<PaperRequestId>(args.requestId) }, actor, exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '提交模拟开仓委托', kind: 'other', rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_close_position',
    description: '按当前公开盘口减少共享模拟账户中的指定持仓。省略quantity全部平仓；提供正十进制数量则部分平仓。先用paper_account取得positionId，重试保留requestId。不会提交真实平仓订单。',
    parameters: {
      requestId: REQUEST_ID, positionId: RECORD_ID,
      quantity: { type: 'string', description: '可选正普通十进制数量，最多80字符；省略时全部平仓。' },
    }, output: output(RECEIPT),
    execute(args, exec) {
      exactArguments(args, ['requestId', 'positionId', 'quantity'])
      identifier(args.requestId, 'requestId')
      identifier(args.positionId, 'positionId')
      if (args.quantity !== undefined) positiveDecimal(args.quantity, 'quantity')
      return ctx.paperTrading.execute({ ...args, operation: 'close-position',
        requestId: brandString<PaperRequestId>(args.requestId), positionId: brandString<PaperRecordId>(args.positionId),
      }, actorFor(ctx, exec), exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '提交模拟平仓委托', kind: 'other', rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_cancel_order',
    description: '撤销共享模拟账户中尚未成交的限价委托并释放冻结资金。用paper_account或paper_records取得orderId，重试保留requestId。已经成交的订单不能撤销；不会发送真实撤单请求。',
    parameters: { requestId: REQUEST_ID, orderId: RECORD_ID }, output: output(RECEIPT),
    execute(args, exec) {
      exactArguments(args, ['requestId', 'orderId'])
      identifier(args.requestId, 'requestId')
      identifier(args.orderId, 'orderId')
      return ctx.paperTrading.execute({ operation: 'cancel-order', requestId: brandString<PaperRequestId>(args.requestId),
        orderId: brandString<PaperRecordId>(args.orderId) }, actorFor(ctx, exec), exec.signal)
    },
    presentCall: args => ({ card: 'generic', title: '撤销模拟委托', kind: 'other', rawInput: args }),
  }))
  ctx.tools.register(defineTool({
    name: 'paper_records',
    description: `分页读取共享模拟账户的完整持久化历史。kind为orders、trades、ledger、risk或equity；limit为1至${PAPER_RECORDS_PAGE_LIMIT}的整数。下一页使用上次返回的nextCursor；null表示已无后续页。金额与数量保留十进制字符串。`,
    parameters: {
      kind: { ...TEXT, enum: ['orders', 'trades', 'ledger', 'risk', 'equity'] },
      cursor: { type: 'string', description: '上一页返回的nextCursor；第一页省略。' },
      limit: { ...INTEGER, description: `本页最多返回的记录数，1至${PAPER_RECORDS_PAGE_LIMIT}。` },
    }, output: output(RECORDS),
    async execute(args, exec) {
      exactArguments(args, ['kind', 'cursor', 'limit'])
      if (args.limit < 1 || args.limit > PAPER_RECORDS_PAGE_LIMIT) {
        throw new Error(`limit必须为1至${PAPER_RECORDS_PAGE_LIMIT}的整数。`)
      }
      if (args.cursor !== undefined && (!/^(?:0|[1-9]\d*)$/.test(args.cursor) || !Number.isSafeInteger(Number(args.cursor)))) {
        throw new Error('历史分页cursor必须使用上一页返回的有效游标。')
      }
      actorFor(ctx, exec)
      const value = await ctx.paperTrading.records(args)
      return { ...value, records: [...value.records] }
    },
    presentCall: args => ({ card: 'generic', title: '读取模拟交易记录', kind: 'read', rawInput: args }),
  }))
}
