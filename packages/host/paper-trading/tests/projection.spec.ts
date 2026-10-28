import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '../../market-binance/src/execution-types.ts'
import { describe, expect, it } from 'vitest'
import { executeCommand, initialState } from '../src/engine.ts'
import { project, publicOrder, publicPosition, publicTrade } from '../src/projection.ts'
import type { EnginePolicy, PaperActor, PaperActorId, PaperRequestId } from '../src/types.ts'

const actor: PaperActor = { kind: 'agent', name: 'agent', id: brandString<PaperActorId>('agent:test') }
const policy: EnginePolicy = { makerFeeRate: '0.001', takerFeeRate: '0.002', maxLeverage: 20, maxPositions: 10, maxOpenOrders: 10, maxRecords: 100, quoteMaxAgeMs: 100 }
const quote: ExecutionQuote = {
  symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
  markPrice: '100', observedAt: 1000, exchangeTime: 1000, bids: [{ price: '99', quantity: '100' }], asks: [{ price: '101', quantity: '100' }],
  rules: { priceTick: '1', minPrice: '1', maxPrice: '1000', quantityStep: '0.1', minQuantity: '0.1', maxQuantity: '100', marketQuantityStep: '0', marketMinQuantity: '0', marketMaxQuantity: '0', minNotional: '5' },
}
const quotes = new Map([['usdm:BTCUSDT', quote]])
const requestId = brandString<PaperRequestId>('request')
function account() {
  return executeCommand(initialState(1000), { operation: 'create-account', requestId, name: 'account', asset: 'USDT', initialCapital: '1000' }, actor, quotes, policy, 1000).state
}
function order(type: 'market' | 'limit' = 'market') {
  return { operation: 'place-order' as const, requestId, product: 'usdm' as const, symbol: 'BTCUSDT', side: 'long' as const, type, quantity: '1', leverage: 10, price: '95' }
}

describe('账本公开投影', () => {
  it('空账本保留明确能力与状态时刻', () => {
    const snapshot = project(initialState(1000), policy, 1100, 5)
    expect(snapshot).toMatchObject({ account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], statistics: null,
      meta: { asOf: 1000, pricingStatus: 'empty', historyLimit: 5, historyTruncated: false,
        policy: { fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' } } })
  })

  it('剥离持久化内部字段且不会暴露可变引用', () => {
    const state = executeCommand(account(), order(), actor, quotes, policy, 1000).state
    const snapshot = project(state, policy, 1050, 5)
    expect(snapshot.positions[0]).not.toHaveProperty('entryNotional')
    expect(snapshot.positions[0]).not.toHaveProperty('entryFees')
    expect(snapshot.positions[0]).not.toHaveProperty('markObservedAt')
    expect(snapshot.orders[0]).not.toHaveProperty('reservedMargin')
    expect(snapshot.orders[0]).not.toHaveProperty('reservedFee')
    expect(snapshot.orders[0]).not.toHaveProperty('leverage')
    expect(snapshot.trades[0]).not.toHaveProperty('realizedPnl')
    expect(snapshot.trades[0]).not.toHaveProperty('entryFee')
    expect(publicPosition(state.positions[0]!)).toEqual(snapshot.positions[0])
    expect(publicOrder(state.orders[0]!)).toEqual(snapshot.orders[0])
    expect(publicTrade(state.trades[0]!)).toEqual(snapshot.trades[0])
    snapshot.positions[0]!.actor.name = 'changed'
    expect(state.positions[0]?.actor.name).toBe('agent')
    expect(snapshot.meta).toMatchObject({ asOf: 1000, pricingStatus: 'fresh' })
    expect(project(state, policy, 1101, 5).meta.pricingStatus).toBe('stale')
  })

  it('最近历史之外仍包含所有活动委托，统计始终读取全账本', () => {
    let state = executeCommand(account(), order('limit'), actor, quotes, policy, 1000).state
    state = executeCommand(state, order(), actor, quotes, policy, 1000).state
    state = executeCommand(state, order(), actor, quotes, policy, 1000).state
    const snapshot = project(state, policy, 1000, 1)
    expect(snapshot.orders).toHaveLength(2)
    expect(snapshot.orders.map(value => value.status)).toEqual(['new', 'filled'])
    expect(snapshot.trades).toHaveLength(1)
    expect(snapshot.ledger).toHaveLength(1)
    expect(snapshot.statistics?.netPnl).toBe('-2.404')
    expect(snapshot.statistics?.contracts).toEqual([{ symbol: 'BTCUSDT', pnl: '-2.404', trades: 2 }])
    expect(snapshot.meta.historyTruncated).toBe(true)
    expect(state.orders).toHaveLength(3)
  })

  it('盈利和亏损均按已分摊双边费用统计', () => {
    let state = executeCommand(account(), order(), actor, quotes, policy, 1000).state
    const positionId = state.positions[0]!.id
    state = executeCommand(state, { operation: 'close-position', requestId, positionId }, actor,
      new Map([['usdm:BTCUSDT', { ...quote, bids: [{ price: '110', quantity: '100' }] }]]), policy, 1000).state
    expect(project(state, policy, 1000, 100).statistics).toMatchObject({ netPnl: '8.578', returnPercent: '0.8578', closedTrades: 1, winRatePercent: '100', profitFactor: null })
    state = executeCommand(state, order(), actor, quotes, policy, 1000).state
    state = executeCommand(state, { operation: 'close-position', requestId, positionId: state.positions[0]!.id }, actor, quotes, policy, 1000).state
    expect(project(state, policy, 1000, 100).statistics).toMatchObject({ closedTrades: 2, winRatePercent: '50', profitFactor: '3.5741666666666666666666666666666666666667' })
  })
})
