import Big from 'big.js'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '../../market-binance/src/execution-types.ts'
import { describe, expect, it } from 'vitest'
import { EngineError, executeCommand, initialState, reconcile } from '../src/engine.ts'
import { project } from '../src/projection.ts'
import type { EngineState } from '../src/state.ts'
import type { EnginePolicy, PaperActor, PaperActorId, PaperCommand, PaperRecordId, PaperRequestId, PlaceOrderCommand } from '../src/types.ts'

const now = 1000
const actor: PaperActor = { kind: 'human', name: '测试用户', id: brandString<PaperActorId>('human:local') }
const policy: EnginePolicy = {
  makerFeeRate: '0.001', takerFeeRate: '0.002', maxLeverage: 20,
  maxPositions: 5, maxOpenOrders: 5, maxRecords: 100, quoteMaxAgeMs: 100,
}
const requestId = brandString<PaperRequestId>('test-request')

function quote(fields: Partial<ExecutionQuote> = {}): ExecutionQuote {
  return {
    symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT',
    contractType: 'PERPETUAL', status: 'TRADING', observedAt: now, exchangeTime: now,
    markPrice: '100', bids: [{ price: '99', quantity: '10' }], asks: [{ price: '101', quantity: '10' }],
    rules: { priceTick: '1', minPrice: '1', maxPrice: '1000', quantityStep: '0.1', minQuantity: '0.1', maxQuantity: '100',
      marketQuantityStep: '0.1', marketMinQuantity: '0.1', marketMaxQuantity: '100', minNotional: '5' },
    ...fields,
  }
}
const quotes = (value = quote()) => new Map([[`usdm:${value.symbol}`, value]])
const open = (fields: Partial<PlaceOrderCommand> = {}): PlaceOrderCommand => ({
  operation: 'place-order', requestId, product: 'usdm', symbol: 'BTCUSDT', side: 'long', type: 'market', quantity: '2', leverage: 10, ...fields,
})
function apply(state: EngineState, command: PaperCommand, value = quote(), rules = policy, at = now) {
  return executeCommand(state, command, actor, quotes(value), rules, at)
}
function account(capital = '1000'): EngineState {
  return apply(initialState(now), { operation: 'create-account', requestId, name: '共享账户', initialCapital: capital, asset: 'USDT' }).state
}
function reject(command: PaperCommand, code: string, state = account(), value = quote(), rules = policy, at = now) {
  const before = JSON.stringify(state)
  expect(() => apply(state, command, value, rules, at)).toThrow(EngineError)
  expect(() => apply(state, command, value, rules, at)).toThrow(expect.objectContaining({ code }))
  expect(JSON.stringify(state)).toBe(before)
}
const positionId = (state: EngineState) => state.positions[0]!.id

describe('模拟共享账本写入', () => {
  it('分配资金、初始流水和回执，在输入状态之外提交', () => {
    const state = initialState(now)
    const result = apply(state, { operation: 'create-account', requestId, name: '共享账户', initialCapital: '1000.000', asset: 'USDT' })
    expect(result.receipt).toMatchObject({ operation: 'create-account', requestId, status: 'created', revision: 1, replayed: false })
    expect(result.state.account).toMatchObject({ initialCapital: '1000', balance: '1000', asset: 'USDT' })
    expect(result.state.ledger).toMatchObject([{ type: 'initial', amount: '1000', balance: '1000' }])
    expect(state.account).toBeNull()
    reject({ operation: 'create-account', requestId, name: '再建', initialCapital: '1', asset: 'USDC' }, 'account-exists', result.state)
    reject(open(), 'account-required', initialState(now))
  })

  it('买入按asks加权全成交，实际手续费与保证金各记一次', () => {
    const result = apply(account(), open(), quote({ asks: [{ price: '101', quantity: '1' }, { price: '103', quantity: '1' }] }))
    expect(result.receipt.status).toBe('filled')
    expect(result.state.positions[0]).toMatchObject({ quantity: '2', entryPrice: '102', entryNotional: '204', margin: '20.4', unrealizedPnl: '-4' })
    expect(result.state.trades[0]).toMatchObject({ price: '102', amount: '204', fee: '0.408', effect: 'open', realizedPnl: null })
    expect(project(result.state, policy, now, 100).account).toMatchObject({ balance: '999.592', margin: '20.4', equity: '995.592', available: '975.192', fees: '0.408', realizedPnl: '0' })
    expect(result.state.ledger.map(entry => entry.type)).toEqual(['initial', 'fee'])
  })

  it('同向加仓使用加权成本，拒绝反手或杠杆变化', () => {
    const first = apply(account(), open({ quantity: '1' })).state
    const second = apply(first, open({ quantity: '1' }), quote({ asks: [{ price: '103', quantity: '10' }] })).state
    expect(second.positions).toHaveLength(1)
    expect(second.positions[0]).toMatchObject({ quantity: '2', entryPrice: '102', entryNotional: '204', margin: '20.4' })
    reject(open({ side: 'short' }), 'opposite-position', second)
    reject(open({ leverage: 5 }), 'leverage-mismatch', second)
  })

  it('市价部分与全部平仓按比例释放保证金，并逐笔结算盈亏和手续费', () => {
    const entered = apply(account(), open()).state
    const first = apply(entered, { operation: 'close-position', requestId, positionId: positionId(entered), quantity: '0.5' }, quote({ bids: [{ price: '110', quantity: '10' }] })).state
    expect(first.positions[0]).toMatchObject({ quantity: '1.5', margin: '15.15', entryNotional: '151.5' })
    expect(first.trades[1]).toMatchObject({ effect: 'close', realizedPnl: '4.5', fee: '0.11' })
    const final = apply(first, { operation: 'close-position', requestId, positionId: positionId(first) }, quote({ bids: [{ price: '90', quantity: '10' }] })).state
    expect(final.positions).toEqual([])
    expect(project(final, policy, now, 100).account).toMatchObject({ margin: '0', realizedPnl: '-12', fees: '0.784', balance: '987.216', equity: '987.216', available: '987.216' })
    expect(final.ledger.filter(entry => entry.type === 'realized').map(entry => entry.amount)).toEqual(['4.5', '-16.5'])
  })

  it('卖出开空使用bids，买入平空使用asks', () => {
    const entered = apply(account(), open({ side: 'short', quantity: '1' })).state
    expect(entered.trades[0]).toMatchObject({ price: '99', side: 'short' })
    const closed = apply(entered, { operation: 'close-position', requestId, positionId: positionId(entered) }, quote({ asks: [{ price: '90', quantity: '10' }] })).state
    expect(closed.trades[1]).toMatchObject({ price: '90', realizedPnl: '9', side: 'short' })
  })

  it('限价挂单冻结保证金和手续费，撤单完整释放', () => {
    const result = apply(account(), open({ type: 'limit', price: '95' }))
    expect(result.receipt.status).toBe('new')
    expect(result.state.orders[0]).toMatchObject({ status: 'new', reservedMargin: '19', reservedFee: '0.19', leverage: 10 })
    expect(project(result.state, policy, now, 100).account).toMatchObject({ balance: '1000', margin: '0', frozen: '19.19', available: '980.81' })
    const closed = apply(result.state, { operation: 'cancel-order', requestId, orderId: result.receipt.recordId }).state
    expect(closed.orders[0]).toMatchObject({ status: 'cancelled', reservedMargin: '0', reservedFee: '0' })
    expect(project(closed, policy, now, 100).account?.available).toBe('1000')
    reject({ operation: 'cancel-order', requestId, orderId: result.receipt.recordId }, 'order-not-open', closed)
  })

  it('之后采样穿价按限价maker成交，并把冻结转换为持仓', () => {
    const resting = apply(account('19.19'), open({ type: 'limit', price: '95' })).state
    const filled = reconcile(resting, quotes(quote({ observedAt: 1010, asks: [{ price: '94', quantity: '0.1' }] })), policy, 1010)
    expect(filled.orders[0]).toMatchObject({ status: 'filled', reservedMargin: '0', reservedFee: '0' })
    expect(filled.trades[0]).toMatchObject({ price: '95', fee: '0.19' })
    expect(filled.positions[0]).toMatchObject({ quantity: '2', margin: '19' })
    expect(filled.account?.balance).toBe('19')
    expect(reconcile(filled, quotes(quote({ observedAt: 1010 })), policy, 1010)).toEqual(filled)
  })

  it('提交即穿价的限价按taker深度成交，不能越限价或部分成交', () => {
    const result = apply(account(), open({ type: 'limit', price: '102' }))
    expect(result.state.trades[0]).toMatchObject({ price: '101', fee: '0.404' })
    reject(open({ type: 'limit', price: '102' }), 'insufficient-depth', account(), quote({ asks: [{ price: '101', quantity: '1' }, { price: '103', quantity: '10' }] }))
    reject(open(), 'insufficient-depth', account(), quote({ asks: [{ price: '101', quantity: '1' }] }))
  })

  it('挂单也约束同symbol方向与杠杆', () => {
    const resting = apply(account(), open({ type: 'limit', price: '95' })).state
    reject(open({ side: 'short' }), 'opposite-position', resting)
    reject(open({ leverage: 5 }), 'leverage-mismatch', resting)
    reject(open({ type: 'limit', price: '95' }), 'order-capacity', resting, quote(), { ...policy, maxOpenOrders: 1 })
  })

  it('资金不足和负权益禁止增加风险，但允许平仓并如实显示负余额', () => {
    reject(open(), 'insufficient-funds', account('10'))
    const entered = apply(account('12'), open({ quantity: '1' })).state
    const marked = reconcile(entered, quotes(quote({ markPrice: '1', observedAt: 1010 })), policy, 1010)
    expect(project(marked, policy, 1010, 100).account?.equity).toBe('-88.202')
    reject(open({ quantity: '0.1' }), 'insufficient-funds', marked, quote({ markPrice: '1', observedAt: 1010 }), policy, 1010)
    const closed = apply(marked, { operation: 'close-position', requestId, positionId: positionId(marked) }, quote({ bids: [{ price: '1', quantity: '10' }], observedAt: 1010 }), policy, 1010).state
    expect(closed.account?.balance).toBe('-88.204')
    expect(closed.positions).toEqual([])
  })

  it('全笔预测记录容量，保留完整平仓和撤单审计', () => {
    reject(open(), 'record-capacity', account(), quote(), { ...policy, maxRecords: 3 })
    const entered = apply(account(), open()).state
    const limited = { ...policy, maxRecords: 4 }
    const closed = apply(entered, { operation: 'close-position', requestId, positionId: positionId(entered) }, quote(), limited).state
    expect(closed.orders).toHaveLength(2)
    expect(closed.ledger).toHaveLength(4)
    reject(open(), 'record-capacity', closed, quote(), limited)
    const resting = apply(account(), open({ type: 'limit', price: '95' })).state
    expect(apply(resting, { operation: 'cancel-order', requestId, orderId: resting.orders[0]!.id }, quote(), { ...policy, maxRecords: 1 }).state.orders[0]?.status).toBe('cancelled')
  })

  it('新仓成交后即刻浮亏也必须有足够资金支撑保证金', () => {
    reject(open({ quantity: '1' }), 'insufficient-funds', account('11'))
    const first = apply(account('22'), open({ quantity: '1' })).state
    reject(open({ quantity: '1' }), 'insufficient-funds', first)
  })

  it('新风险先刷新全部现有持仓报价，缺失或过期不能借用旧浮盈', () => {
    const entered = apply(account('12'), open({ quantity: '1' })).state
    const eth = quote({ symbol: 'ETHUSDT', baseAsset: 'ETH', observedAt: 1010 })
    const command = open({ symbol: 'ETHUSDT', quantity: '0.1' })
    expect(() => executeCommand(entered, command, actor, quotes(eth), policy, 1010)).toThrow(expect.objectContaining({ code: 'quote-unavailable' }))
    const stale = new Map([...quotes(eth), ...quotes(quote({ observedAt: 800 }))])
    expect(() => executeCommand(entered, command, actor, stale, policy, 1010)).toThrow(expect.objectContaining({ code: 'quote-stale' }))
    const loss = new Map([...quotes(eth), ...quotes(quote({ observedAt: 1010, markPrice: '1' }))])
    expect(() => executeCommand(entered, command, actor, loss, policy, 1010)).toThrow(expect.objectContaining({ code: 'insufficient-funds' }))
    expect(entered.positions[0]?.markPrice).toBe('100')
  })

  it('挂单穿价前先统一更新所有持仓，其他报价缺失时暂缓新增风险', () => {
    let state = apply(account('40'), open({ type: 'limit', price: '95', quantity: '1' })).state
    const eth = quote({ symbol: 'ETHUSDT', baseAsset: 'ETH' })
    state = executeCommand(state, open({ symbol: 'ETHUSDT', quantity: '1' }), actor, quotes(eth), policy, now).state
    const crossing = quote({ observedAt: 1010, asks: [{ price: '94', quantity: '10' }] })
    const missing = reconcile(state, quotes(crossing), policy, 1010)
    expect(missing.orders[0]?.status).toBe('new')
    const losingEth = quote({ symbol: 'ETHUSDT', baseAsset: 'ETH', observedAt: 1010, markPrice: '1' })
    const repriced = reconcile(state, new Map([...quotes(crossing), ...quotes(losingEth)]), policy, 1010)
    expect(repriced.orders[0]?.status).toBe('cancelled')
    expect(repriced.risk[0]?.condition).toBe('insufficient-funds')
    expect(repriced.positions.map(position => position.symbol)).toEqual(['ETHUSDT'])
  })

  it('部分平仓分摊入场手续费，微利但双边费后亏损的交易不是胜利', () => {
    const entered = apply(account(), open({ quantity: '2' })).state
    const closed = apply(entered, { operation: 'close-position', requestId, positionId: positionId(entered), quantity: '1' }, quote({ bids: [{ price: '101.1', quantity: '10' }] })).state
    expect(closed.positions[0]?.entryFees).toBe('0.202')
    expect(closed.trades[1]).toMatchObject({ realizedPnl: '0.1', entryFee: '0.202', fee: '0.2022' })
    expect(project(closed, policy, now, 100).statistics?.winRatePercent).toBe('0')
  })

  it('权益曲线容量耗尽仍累计保留最大回撤，标记价时间取较早响应', () => {
    let state = apply(account('1000'), open({ quantity: '1' })).state
    state.equity = [{ time: now, value: '1000' }]
    state = reconcile(state, quotes(quote({ observedAt: 1010, exchangeTime: 1005, markPrice: '90' })), { ...policy, maxRecords: 1 }, 1010)
    expect(state.positions[0]?.markObservedAt).toBe(1005)
    expect(state.equityTruncated).toBe(true)
    expect(state.equity).toHaveLength(1)
    expect(project(state, policy, 1010, 100).statistics?.maxDrawdownPercent).toBe('1.1202')
    state = reconcile(state, quotes(quote({ observedAt: 1020, exchangeTime: 1020, markPrice: '100' })), { ...policy, maxRecords: 1 }, 1020)
    expect(project(state, policy, 1020, 100).statistics?.maxDrawdownPercent).toBe('1.1202')
    expect(project(state, policy, 1020, 100).meta.historyTruncated).toBe(true)
  })

  it('独立Big精度保留超过双精度的资金与反复部分平仓成本', () => {
    const oldDp = Big.DP
    Big.DP = 0
    try {
      const fine = quote({ asks: [{ price: '101.000000000000000001', quantity: '10' }], rules: { ...quote().rules, priceTick: '0.000000000000000001' } })
      let state = apply(account('1000.000000000000000001'), open({ quantity: '3', leverage: 3 }), fine).state
      expect(state.trades[0]?.amount).toBe('303.000000000000000003')
      const id = positionId(state)
      for (let index = 0; index < 3; index++) state = apply(state, { operation: 'close-position', requestId, positionId: id, quantity: '1' }, fine).state
      expect(state.positions).toEqual([])
      expect(project(state, policy, now, 100).account?.realizedPnl).toBe('-6.000000000000000003')
    } finally { Big.DP = oldDp }
  })

  it('空账户和没有新价格的采样不创建任何记录', () => {
    const empty = initialState(now)
    expect(reconcile(empty, new Map(), policy, now)).toBe(empty)
    const allocated = account()
    expect(reconcile(allocated, new Map(), policy, now)).toBe(allocated)
    const entered = apply(allocated, open()).state
    expect(reconcile(entered, quotes(quote({ observedAt: 800 })), policy, now)).toBe(entered)
    expect(reconcile(entered, quotes(quote({ contractType: 'CURRENT_QUARTER' })), policy, now)).toBe(entered)
  })

  it('限价卖出在深度超出价格下限时整笔拒绝', () => {
    reject(open({ side: 'short', type: 'limit', price: '98' }), 'insufficient-depth', account(),
      quote({ bids: [{ price: '99', quantity: '1' }, { price: '97', quantity: '10' }] }))
  })

  it('挂空单待穿价，忽略空盘口和没有穿价的采样', () => {
    const resting = apply(account(), open({ side: 'short', type: 'limit', price: '105' })).state
    const empty = quote({ observedAt: 1010, bids: [] })
    expect(reconcile(resting, quotes(empty), policy, 1010).orders[0]?.status).toBe('new')
    expect(reconcile(resting, quotes(quote({ observedAt: 1010 })), policy, 1010).orders[0]?.status).toBe('new')
    const filled = reconcile(resting, quotes(quote({ observedAt: 1010, bids: [{ price: '106', quantity: '0.1' }] })), policy, 1010)
    expect(filled.trades[0]).toMatchObject({ side: 'short', price: '105', fee: '0.21' })
    expect(filled.positions[0]?.unrealizedPnl).toBe('10')
    const noBids = apply(account(), open({ side: 'short', type: 'limit', price: '105' }), quote({ bids: [] })).state
    expect(noBids.orders[0]?.status).toBe('new')
  })

  it('挂单未来成交槽位预留，退出消耗额外记录后会撤销不能容纳的开仓单', () => {
    let state = apply(account(), open()).state
    state = apply(state, open({ type: 'limit', price: '95' })).state
    const fullAtCommit = { ...policy, maxRecords: 7 }
    state = apply(state, { operation: 'close-position', requestId, positionId: positionId(state) }, quote(), fullAtCommit).state
    const cancelled = reconcile(state, quotes(quote({ observedAt: 1010, asks: [{ price: '94', quantity: '10' }] })), fullAtCommit, 1010)
    expect(cancelled.orders.find(order => order.type === 'limit')?.status).toBe('cancelled')
    expect(cancelled.risk[0]?.condition).toBe('record-capacity')
    expect(project(cancelled, policy, 1010, 100).account?.frozen).toBe('0')
  })

  it('正收益刷新累计权益峰值而同值报价不重复曲线点', () => {
    const entered = apply(account(), open()).state
    const grown = reconcile(entered, quotes(quote({ observedAt: 1010, markPrice: '150' })), policy, 1010)
    expect(grown.peakEquity).toBe('1097.596')
    const same = reconcile(grown, quotes(quote({ observedAt: 1020, markPrice: '150' })), policy, 1020)
    expect(same.equity).toEqual(grown.equity)
    expect(same.positions[0]?.markObservedAt).toBe(now)
  })
})

describe('执行报价与交易规则', () => {
  it.each([
    [{ quantity: '0' }, 'invalid-quantity'], [{ quantity: '1.01' }, 'quantity-step'], [{ quantity: '0.01' }, 'quantity-min'],
    [{ quantity: '101' }, 'quantity-max'], [{ leverage: 0 }, 'invalid-leverage'], [{ leverage: 21 }, 'invalid-leverage'],
    [{ type: 'limit', price: '95.5' }, 'price-tick'], [{ type: 'limit', price: '0.1' }, 'price-min'],
    [{ type: 'limit', price: '1001' }, 'price-max'], [{ type: 'limit' }, 'price-required'],
  ] as const)('拒绝不符合规则的请求 %j', (fields, code) => { reject(open(fields), code) })

  it('缺少、过期和未来报价明确拒绝，错结算币与非永续不可交易', () => {
    expect(() => executeCommand(account(), open(), actor, new Map(), policy, now)).toThrow(expect.objectContaining({ code: 'quote-unavailable' }))
    reject(open(), 'quote-stale', account(), quote({ observedAt: 899 }))
    reject(open(), 'quote-stale', account(), quote({ observedAt: 1001 }))
    reject(open(), 'quote-stale', account(), quote({ exchangeTime: 899 }))
    reject(open(), 'quote-stale', account(), quote({ exchangeTime: 1001 }))
    reject(open(), 'unsupported-contract', account(), quote({ contractType: 'CURRENT_QUARTER' }))
    reject(open(), 'unsupported-contract', account(), quote({ marginAsset: 'USDC' }))
    reject(open(), 'unsupported-contract', account(), quote({ quoteAsset: 'USDC' }))
  })

  it('拒绝非正初始资金与不允许的仓位数量，零价格下限仍不接受零价格', () => {
    reject({ operation: 'create-account', requestId, name: 'empty', initialCapital: '0', asset: 'USDT' }, 'invalid-capital', initialState(now))
    reject(open(), 'position-capacity', account(), quote(), { ...policy, maxPositions: 0 })
    reject(open({ type: 'limit', price: '0' }), 'invalid-price', account(), quote({ rules: { ...quote().rules, minPrice: '0' } }))
  })

  it('数量通用规则、市价附加规则与成交额各自验证', () => {
    const base = quote()
    reject(open({ quantity: '1.5' }), 'market-quantity-step', account(), quote({ rules: { ...base.rules, marketQuantityStep: '1' } }))
    reject(open({ quantity: '1' }), 'market-quantity-min', account(), quote({ rules: { ...base.rules, marketMinQuantity: '2' } }))
    reject(open(), 'market-quantity-max', account(), quote({ rules: { ...base.rules, marketMaxQuantity: '1' } }))
    reject(open({ quantity: '0.1' }), 'min-notional', account(), quote({ rules: { ...base.rules, minNotional: '11' } }))
    expect(apply(account(), open({ quantity: '1.5' }), quote({ rules: { ...base.rules, marketQuantityStep: '0', marketMinQuantity: '0', marketMaxQuantity: '0' } })).receipt.status).toBe('filled')
    expect(apply(account(), open({ type: 'limit', price: '95', quantity: '1.5' }), quote({ rules: { ...base.rules, marketQuantityStep: '1' } })).receipt.status).toBe('new')
  })

  it('缺失持仓、委托与过量平仓不改变账本', () => {
    reject({ operation: 'close-position', requestId, positionId: brandString<PaperRecordId>('missing') }, 'position-not-found')
    reject({ operation: 'cancel-order', requestId, orderId: brandString<PaperRecordId>('missing') }, 'order-not-found')
    const entered = apply(account(), open()).state
    reject({ operation: 'close-position', requestId, positionId: positionId(entered), quantity: '3' }, 'close-quantity', entered)
  })
})
