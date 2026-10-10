/** 原子模拟成交与简化交叉保证金；所有写入在输入账本的副本上完成。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ExecutionQuote, ExecutionQuoteLevel } from '@deepseek-ai/dsh-host-market-binance'
import { decimal, finances } from './engine-decimal.ts'
import { initialState } from './state.ts'
import type { EngineAccount, EngineOrder, EngineState } from './state.ts'
import type { EnginePolicy, PaperActor, PaperCommand, PaperReceipt, PaperRecordId, PlaceOrderCommand } from './types.ts'

export { initialState }
export type { EngineState }

/** 规则拒绝保留稳定code，服务可直接映射为结构化错误。 */
export class EngineError extends Error {
  /**
   * 创建可由消费端映射的拒绝原因。
   * @param code - 稳定错误码。
   * @param message - 面向调用者的拒绝说明。
   */
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'EngineError'
  }
}

function fail(code: string, message: string): never { throw new EngineError(code, message) }
function id(state: EngineState): PaperRecordId {
  state.sequence++
  return brandString<PaperRecordId>(`paper-${state.sequence}`)
}
function requireAccount(state: EngineState): EngineAccount {
  if (state.account === null) fail('account-required', '请先创建共享模拟账户。')
  return state.account
}
function recordCount(state: EngineState): number {
  return state.orders.length + state.trades.length + state.ledger.length + state.risk.length
}
function reserveCapacity(state: EngineState, policy: EnginePolicy, additions: number): void {
  const reserved = state.orders.filter(order => order.status === 'new').length * 2
  if (recordCount(state) + reserved + additions > policy.maxRecords) fail('record-capacity', '模拟账本记录容量已满；仍可平仓和撤单。')
}
function freshQuote(quote: ExecutionQuote, policy: EnginePolicy, now: number): boolean {
  return quote.observedAt <= now && now - quote.observedAt <= policy.quoteMaxAgeMs
    && quote.exchangeTime <= now && now - quote.exchangeTime <= policy.quoteMaxAgeMs
}
function supportedQuote(account: EngineAccount, symbol: string, quote: ExecutionQuote): boolean {
  return quote.symbol === symbol && quote.contractType === 'PERPETUAL'
    && quote.quoteAsset === account.asset && quote.marginAsset === account.asset
}
function quoteFor(
  state: EngineState, symbol: string, quotes: ReadonlyMap<string, ExecutionQuote>, policy: EnginePolicy, now: number,
): ExecutionQuote {
  const quote = quotes.get(`usdm:${symbol}`)
  if (quote === undefined) fail('quote-unavailable', '无法获得完整的公开执行报价。')
  if (!freshQuote(quote, policy, now)) fail('quote-stale', '执行报价已过期或时间无效，请刷新后重试。')
  const account = requireAccount(state)
  if (!supportedQuote(account, symbol, quote)) {
    fail('unsupported-contract', '仅支持与账户结算币一致的美元本位永续合约。')
  }
  return quote
}
function bounds(value: string, minimum: string, maximum: string, prefix: string): void {
  if (decimal(minimum).gt(0) && decimal(value).lt(minimum)) fail(`${prefix}-min`, '交易数值低于交易所下限。')
  if (decimal(maximum).gt(0) && decimal(value).gt(maximum)) fail(`${prefix}-max`, '交易数值超过交易所上限。')
}
function quantityRules(quantity: string, quote: ExecutionQuote, market: boolean): void {
  if (decimal(quantity).lte(0)) fail('invalid-quantity', '交易数量必须大于零。')
  const rules = quote.rules
  bounds(quantity, rules.minQuantity, rules.maxQuantity, 'quantity')
  if (!decimal(quantity).mod(rules.quantityStep).eq(0)) fail('quantity-step', '交易数量不符合交易所步长。')
  if (market) {
    bounds(quantity, rules.marketMinQuantity, rules.marketMaxQuantity, 'market-quantity')
    if (decimal(rules.marketQuantityStep).gt(0) && !decimal(quantity).mod(rules.marketQuantityStep).eq(0)) {
      fail('market-quantity-step', '市价数量不符合交易所附加步长。')
    }
  }
}
function priceRules(price: string, quote: ExecutionQuote): void {
  bounds(price, quote.rules.minPrice, quote.rules.maxPrice, 'price')
  if (decimal(price).lte(0)) fail('invalid-price', '限价必须大于零。')
  if (!decimal(price).mod(quote.rules.priceTick).eq(0)) fail('price-tick', '限价不符合交易所价格步长。')
}
function notionalRules(amount: string, quote: ExecutionQuote): void {
  if (decimal(amount).lt(quote.rules.minNotional)) fail('min-notional', '成交金额低于交易所最小成交额。')
}
function depthFill(levels: readonly ExecutionQuoteLevel[], quantity: string, side: 'buy' | 'sell', limit: string | null): { price: string; amount: string } {
  let remaining = decimal(quantity)
  let amount = decimal(0)
  for (const level of levels) {
    if (limit !== null && (side === 'buy' ? decimal(level.price).gt(limit) : decimal(level.price).lt(limit))) break
    const take = remaining.lt(level.quantity) ? remaining : decimal(level.quantity)
    amount = amount.plus(take.times(level.price))
    remaining = remaining.minus(take)
    if (remaining.eq(0)) return { price: amount.div(quantity).toFixed(), amount: amount.toFixed() }
  }
  return fail('insufficient-depth', '公开盘口深度不足，模拟委托未成交。')
}
function updateMarks(state: EngineState, quote: ExecutionQuote): void {
  for (const position of state.positions) {
    if (position.symbol !== quote.symbol) continue
    position.markPrice = decimal(quote.markPrice).toFixed()
    position.markObservedAt = Math.min(quote.observedAt, quote.exchangeTime)
    const difference = decimal(quote.markPrice).times(position.quantity).minus(position.entryNotional)
    position.unrealizedPnl = (position.side === 'long' ? difference : difference.neg()).toFixed()
  }
}
function ledger(state: EngineState, type: 'initial' | 'realized' | 'fee', amount: string, reference: PaperRecordId, now: number): void {
  const account = requireAccount(state)
  account.balance = decimal(account.balance).plus(amount).toFixed()
  state.ledger.push({ id: id(state), type, asset: account.asset, amount, balance: account.balance, occurredAt: now, reference })
}
function checkDirection(state: EngineState, command: PlaceOrderCommand): void {
  const existing = [...state.positions, ...state.orders.filter(order => order.status === 'new')].filter(value => value.symbol === command.symbol)
  if (existing.some(value => value.side !== command.side)) fail('opposite-position', '该合约已有反方向风险，请先平仓或撤单。')
  if (existing.some(value => value.leverage !== command.leverage)) fail('leverage-mismatch', '同一合约的加仓必须使用相同杠杆。')
}
function requireFunds(state: EngineState, amount: string): void {
  const money = finances(state)
  if (money.equity.lte(0) || money.available.lt(amount)) fail('insufficient-funds', '模拟账户可用资金不足。')
}
function openingFill(
  state: EngineState, order: EngineOrder, quote: ExecutionQuote, amount: string, price: string, feeRate: string, now: number,
): void {
  const fee = decimal(amount).times(feeRate).toFixed()
  const margin = decimal(amount).div(order.leverage).toFixed()
  order.reservedMargin = '0'
  order.reservedFee = '0'
  const markDifference = decimal(quote.markPrice).times(order.quantity).minus(amount)
  const openingPnl = order.side === 'long' ? markDifference : markDifference.neg()
  requireFunds(state, decimal(margin).plus(fee).minus(openingPnl).toFixed())
  let position = state.positions.find(value => value.symbol === order.symbol)
  if (position === undefined) {
    position = {
      id: id(state), product: 'usdm', symbol: order.symbol, side: order.side, quantity: order.quantity,
      entryPrice: price, entryNotional: amount, entryFees: fee, markPrice: quote.markPrice,
      markObservedAt: Math.min(quote.observedAt, quote.exchangeTime),
      unrealizedPnl: '0', margin, leverage: order.leverage, openedAt: now, actor: order.actor,
      takeProfit: null, stopLoss: null, quantityAsset: quote.baseAsset, priceAsset: quote.quoteAsset,
      marginAsset: quote.marginAsset, pnlAsset: quote.marginAsset,
    }
    state.positions.push(position)
  } else {
    position.quantity = decimal(position.quantity).plus(order.quantity).toFixed()
    position.entryNotional = decimal(position.entryNotional).plus(amount).toFixed()
    position.entryFees = decimal(position.entryFees).plus(fee).toFixed()
    position.entryPrice = decimal(position.entryNotional).div(position.quantity).toFixed()
    position.margin = decimal(position.margin).plus(margin).toFixed()
  }
  order.status = 'filled'
  order.filled = order.quantity
  state.trades.push({
    id: id(state), orderId: order.id, product: 'usdm', symbol: order.symbol, side: order.side, price,
    quantity: order.quantity, amount, fee, occurredAt: now, actor: order.actor, quantityAsset: quote.baseAsset,
    priceAsset: quote.quoteAsset, amountAsset: quote.marginAsset, feeAsset: quote.marginAsset,
    effect: 'open', realizedPnl: null, entryFee: null,
  })
  ledger(state, 'fee', decimal(fee).neg().toFixed(), order.id, now)
  updateMarks(state, quote)
}
function createOrder(
  state: EngineState, command: PlaceOrderCommand, actor: PaperActor, quote: ExecutionQuote, price: string | null, now: number,
): EngineOrder {
  return {
    id: id(state), product: 'usdm', symbol: command.symbol, side: command.side, type: command.type,
    price, quantity: decimal(command.quantity).toFixed(), filled: '0',
    quantityAsset: quote.baseAsset, status: 'new', createdAt: now, actor, priceAsset: quote.quoteAsset,
    effect: 'open', leverage: command.leverage, reservedMargin: '0', reservedFee: '0',
  }
}
function place(
  state: EngineState, command: PlaceOrderCommand, actor: PaperActor,
  quotes: ReadonlyMap<string, ExecutionQuote>, policy: EnginePolicy, now: number,
): EngineOrder {
  const quote = quoteFor(state, command.symbol, quotes, policy, now)
  if (!Number.isInteger(command.leverage) || command.leverage < 1 || command.leverage > policy.maxLeverage) fail('invalid-leverage', '杠杆必须为允许范围内的整数。')
  checkDirection(state, command)
  const newSymbol = !state.positions.some(position => position.symbol === command.symbol)
    && !state.orders.some(order => order.status === 'new' && order.symbol === command.symbol)
  const symbols = new Set([...state.positions.map(position => position.symbol), ...state.orders.filter(order => order.status === 'new').map(order => order.symbol)])
  if (newSymbol && symbols.size >= policy.maxPositions) fail('position-capacity', '模拟持仓合约数量已达上限。')
  quantityRules(command.quantity, quote, command.type === 'market')
  const limitPrice = command.type === 'limit' ? command.price ?? fail('price-required', '限价委托必须提供价格。') : null
  if (limitPrice !== null) priceRules(limitPrice, quote)
  const buy = command.side === 'long'
  const levels = buy ? quote.asks : quote.bids
  const first = levels.find(level => decimal(level.quantity).gt(0))
  const marketable = limitPrice === null
    || (first !== undefined && (buy ? decimal(first.price).lte(limitPrice) : decimal(first.price).gte(limitPrice)))
  if (!marketable && state.orders.filter(order => order.status === 'new').length >= policy.maxOpenOrders) fail('order-capacity', '未成交模拟委托数量已达上限。')
  reserveCapacity(state, policy, 3)
  updateMarks(state, quote)
  const order = createOrder(state, command, actor, quote, limitPrice === null ? null : decimal(limitPrice).toFixed(), now)
  if (marketable) {
    const fill = depthFill(levels, command.quantity, buy ? 'buy' : 'sell', order.price)
    notionalRules(fill.amount, quote)
    openingFill(state, order, quote, fill.amount, fill.price, policy.takerFeeRate, now)
  } else {
    const amount = decimal(limitPrice).times(command.quantity)
    notionalRules(amount.toFixed(), quote)
    order.reservedMargin = amount.div(command.leverage).toFixed()
    order.reservedFee = amount.times(policy.makerFeeRate).toFixed()
    requireFunds(state, decimal(order.reservedMargin).plus(order.reservedFee).toFixed())
  }
  state.orders.push(order)
  return order
}
function close(state: EngineState, command: Extract<PaperCommand, { operation: 'close-position' }>, actor: PaperActor, quotes: ReadonlyMap<string, ExecutionQuote>, policy: EnginePolicy, now: number): EngineOrder {
  const position = state.positions.find(value => value.id === command.positionId)
  if (position === undefined) fail('position-not-found', '模拟持仓不存在。')
  const quote = quoteFor(state, position.symbol, quotes, policy, now)
  const quantity = command.quantity === undefined ? position.quantity : command.quantity
  if (decimal(quantity).gt(position.quantity)) fail('close-quantity', '平仓数量超过现有持仓。')
  quantityRules(quantity, quote, true)
  const fill = depthFill(position.side === 'long' ? quote.bids : quote.asks, quantity, position.side === 'long' ? 'sell' : 'buy', null)
  const full = decimal(quantity).eq(position.quantity)
  const cost = full ? decimal(position.entryNotional) : decimal(position.entryNotional).times(quantity).div(position.quantity)
  const released = full ? decimal(position.margin) : decimal(position.margin).times(quantity).div(position.quantity)
  const entryFee = full ? decimal(position.entryFees) : decimal(position.entryFees).times(quantity).div(position.quantity)
  const difference = decimal(fill.amount).minus(cost)
  const realized = (position.side === 'long' ? difference : difference.neg()).toFixed()
  const fee = decimal(fill.amount).times(policy.takerFeeRate).toFixed()
  const order: EngineOrder = {
    id: id(state), product: 'usdm', symbol: position.symbol, side: position.side, type: 'market', price: null,
    quantity: decimal(quantity).toFixed(), filled: decimal(quantity).toFixed(), quantityAsset: quote.baseAsset,
    status: 'filled', createdAt: now, actor, priceAsset: quote.quoteAsset, effect: 'close',
    leverage: position.leverage, reservedMargin: '0', reservedFee: '0',
  }
  state.orders.push(order)
  state.trades.push({
    id: id(state), orderId: order.id, product: 'usdm', symbol: position.symbol, side: position.side, price: fill.price,
    quantity: order.quantity, amount: fill.amount, fee, occurredAt: now, actor, quantityAsset: quote.baseAsset,
    priceAsset: quote.quoteAsset, amountAsset: quote.marginAsset, feeAsset: quote.marginAsset,
    effect: 'close', realizedPnl: realized, entryFee: entryFee.toFixed(),
  })
  ledger(state, 'realized', realized, order.id, now)
  ledger(state, 'fee', decimal(fee).neg().toFixed(), order.id, now)
  if (full) state.positions = state.positions.filter(value => value.id !== position.id)
  else {
    position.quantity = decimal(position.quantity).minus(quantity).toFixed()
    position.entryNotional = decimal(position.entryNotional).minus(cost).toFixed()
    position.entryFees = decimal(position.entryFees).minus(entryFee).toFixed()
    position.margin = decimal(position.margin).minus(released).toFixed()
    position.entryPrice = decimal(position.entryNotional).div(position.quantity).toFixed()
  }
  updateMarks(state, quote)
  return order
}
function cancel(state: EngineState, orderId: PaperRecordId): EngineOrder {
  const order = state.orders.find(value => value.id === orderId)
  if (order === undefined) fail('order-not-found', '模拟委托不存在。')
  if (order.status !== 'new') fail('order-not-open', '模拟委托已结束，不能再次撤单。')
  order.status = 'cancelled'
  order.reservedMargin = '0'
  order.reservedFee = '0'
  return order
}
function finish(state: EngineState, now: number, policy: EnginePolicy): void {
  state.revision++
  state.updatedAt = now
  const equity = finances(state).equity.toFixed()
  if (decimal(equity).gt(state.peakEquity)) state.peakEquity = equity
  const drawdown = decimal(state.peakEquity).minus(equity).div(state.peakEquity).times(100)
  if (drawdown.gt(state.maxDrawdownPercent)) state.maxDrawdownPercent = drawdown.toFixed()
  const previous = state.equity.at(-1)
  if (state.account !== null && (previous === undefined || previous.value !== equity)) {
    if (state.equity.length < policy.maxRecords) state.equity.push({ time: now, value: equity })
    else state.equityTruncated = true
  }
}

/**
 * 原子执行一个已认证的模拟命令；拒绝时不改变输入账本。
 * @param input - 最近已提交账本。
 * @param command - 已解析的写入请求。
 * @param actor - 消费端认证的主体。
 * @param quotes - 按usdm:完整symbol索引的报价。
 * @param policy - 已验证的部署规则。
 * @param now - 执行时刻Unix毫秒。
 * @returns 待持久化账本和命令回执。
 */
export function executeCommand(
  input: EngineState, command: PaperCommand, actor: PaperActor,
  quotes: ReadonlyMap<string, ExecutionQuote>, policy: EnginePolicy, now: number,
): { state: EngineState; receipt: PaperReceipt } {
  const state = structuredClone(input)
  let recordId: PaperRecordId
  let status: PaperReceipt['status']
  switch (command.operation) {
    case 'create-account': {
      if (state.account !== null) fail('account-exists', '共享模拟账户已经存在。')
      if (decimal(command.initialCapital).lte(0)) fail('invalid-capital', '初始模拟资金必须大于零。')
      reserveCapacity(state, policy, 1)
      recordId = id(state)
      state.account = { id: recordId, name: command.name, asset: command.asset, initialCapital: decimal(command.initialCapital).toFixed(), balance: '0', createdAt: now }
      ledger(state, 'initial', state.account.initialCapital, recordId, now)
      status = 'created'
      break
    }
    case 'place-order': {
      requireAccount(state)
      for (const position of state.positions) updateMarks(state, quoteFor(state, position.symbol, quotes, policy, now))
      const order = place(state, command, actor, quotes, policy, now)
      recordId = order.id
      status = order.status === 'filled' ? 'filled' : 'new'
      break
    }
    case 'close-position': {
      requireAccount(state)
      recordId = close(state, command, actor, quotes, policy, now).id
      status = 'filled'
      break
    }
    case 'cancel-order': {
      requireAccount(state)
      recordId = cancel(state, command.orderId).id
      status = 'cancelled'
      break
    }
    /* v8 ignore next -- 消费端已解析闭合命令联合，此处只检查新增分支遗漏。 */
    default: return assertNever(command)
  }
  finish(state, now, policy)
  return {
    state,
    receipt: { operation: command.operation, requestId: command.requestId, recordId, revision: state.revision, status, replayed: false },
  }
}

/**
 * 应用新鲜标记价并按采样穿价模型成交挂单；缺失或过期报价保留原值。
 * @param input - 最近已提交账本。
 * @param quotes - 按usdm:完整symbol索引的报价。
 * @param policy - 已验证的部署规则。
 * @param now - 采样时刻Unix毫秒。
 * @returns 有变化时的新账本，否则原账本。
 */
export function reconcile(
  input: EngineState, quotes: ReadonlyMap<string, ExecutionQuote>, policy: EnginePolicy, now: number,
): EngineState {
  if (input.account === null) return input
  const state = structuredClone(input)
  const account = requireAccount(state)
  const symbols = new Set([...state.positions.map(position => position.symbol), ...state.orders.filter(order => order.status === 'new').map(order => order.symbol)])
  const validQuotes = new Map<string, ExecutionQuote>()
  for (const symbol of symbols) {
    const quote = quotes.get(`usdm:${symbol}`)
    if (quote === undefined || !freshQuote(quote, policy, now) || !supportedQuote(account, symbol, quote)) continue
    updateMarks(state, quote)
    validQuotes.set(symbol, quote)
  }
  const allPositionsFresh = state.positions.every(position => validQuotes.has(position.symbol))
  for (const [symbol, quote] of validQuotes) {
    if (!allPositionsFresh) break
    for (const order of state.orders.filter(value => value.status === 'new' && value.symbol === symbol)) {
      // 持久化解析保证new委托为限价单，价格必定存在。
      const price = order.price as string
      const first = (order.side === 'long' ? quote.asks : quote.bids).find(level => decimal(level.quantity).gt(0))
      if (first === undefined || (order.side === 'long' ? decimal(first.price).gt(price) : decimal(first.price).lt(price))) continue
      const committed = recordCount(state) + state.orders.filter(value => value.status === 'new').length * 2
      const amount = decimal(price).times(order.quantity)
      const money = finances(state)
      const difference = decimal(quote.markPrice).times(order.quantity).minus(amount)
      const openingPnl = order.side === 'long' ? difference : difference.neg()
      const needed = amount.div(order.leverage).plus(amount.times(policy.makerFeeRate)).minus(openingPnl)
      const freed = decimal(order.reservedMargin).plus(order.reservedFee)
      const denial = committed > policy.maxRecords ? 'record-capacity'
        : money.equity.lte(0) || money.available.plus(freed).lt(needed) ? 'insufficient-funds' : null
      if (denial !== null) {
        cancel(state, order.id)
        state.risk.push({ id: id(state), severity: 'warning', symbol, condition: denial, result: '限价委托已撤销。', occurredAt: now, actor: order.actor })
        continue
      }
      openingFill(state, order, quote, amount.toFixed(), price, policy.makerFeeRate, now)
    }
  }
  if (JSON.stringify(state) === JSON.stringify(input)) return input
  finish(state, now, policy)
  return state
}
