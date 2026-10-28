import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExecutionQuote } from '../../market-binance/src/execution-types.ts'
import { describe, expect, it } from 'vitest'
import { executeCommand, initialState } from '../src/engine.ts'
import { project, publicTrade } from '../src/projection.ts'
import type { EnginePolicy, PaperActor, PaperActorId, PaperRequestId, PaperSide } from '../src/types.ts'

const owner: PaperActor = { kind: 'agent', name: '开仓成员', id: brandString<PaperActorId>('agent:owner'), sessionId: 'owner' }
const policy: EnginePolicy = { makerFeeRate: '0.001', takerFeeRate: '0.002', maxLeverage: 20, maxPositions: 10, maxOpenOrders: 10, maxRecords: 10000, quoteMaxAgeMs: 100 }

function quote(symbol: string, price: string, now: number): ExecutionQuote {
  return {
    symbol, baseAsset: symbol.replace('USDT', ''), quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
    markPrice: price, observedAt: now, exchangeTime: now, bids: [{ price, quantity: '1000000' }], asks: [{ price, quantity: '1000000' }],
    rules: { priceTick: '0.00000000000000000001', minPrice: '0', maxPrice: '0', quantityStep: '0.00000000000000000001', minQuantity: '0', maxQuantity: '0', marketQuantityStep: '0', marketMinQuantity: '0', marketMaxQuantity: '0', minNotional: '0' },
  }
}

function scenario() {
  let now = 1000
  const prices = new Map<string, string>()
  function quotes(symbol: string, price: string) {
    prices.set(symbol, price)
    return new Map([...prices].map(([current, value]) => [`usdm:${current}`, quote(current, value, now)]))
  }
  let state = executeCommand(initialState(now), {
    operation: 'create-account', requestId: brandString<PaperRequestId>('create'), name: '隔离测试账户', asset: 'USDT', initialCapital: '1000000',
  }, owner, new Map(), policy, now).state
  return {
    get state() { return state },
    open(symbol: string, quantity: string, price: string, actor = owner, side: PaperSide = 'long') {
      now++
      state = executeCommand(state, {
        operation: 'place-order', requestId: brandString<PaperRequestId>(`open-${now}`), product: 'usdm', symbol, side, type: 'market', quantity, leverage: 1,
      }, actor, quotes(symbol, price), policy, now).state
    },
    close(symbol: string, price: string, quantity?: string, actor = owner) {
      now++
      const positionId = state.positions.find(position => position.symbol === symbol)!.id
      state = executeCommand(state, {
        operation: 'close-position', requestId: brandString<PaperRequestId>(`close-${now}`), positionId, ...(quantity === undefined ? {} : { quantity }),
      }, actor, quotes(symbol, price), policy, now).state
    },
    snapshot(historyLimit = 100) { return project(state, policy, now, historyLimit) },
  }
}

describe('完整平仓周期投影', () => {
  it('空账户和未平仓持仓没有已结束记录', () => {
    const run = scenario()
    expect(run.snapshot()).toHaveProperty('closedTrades', [])
    run.open('BTCUSDT', '3', '100')
    expect(run.snapshot()).toHaveProperty('closedTrades', [])
    expect(run.snapshot().positions).toHaveLength(1)
    expect(run.snapshot().trades).toHaveLength(1)
  })

  it('部分平仓仍隐藏整个周期，并保留原始逐笔成交', () => {
    const run = scenario()
    run.open('BTCUSDT', '3', '100')
    run.close('BTCUSDT', '110', '1')
    expect(run.snapshot()).toHaveProperty('closedTrades', [])
    expect(run.snapshot().positions[0]?.quantity).toBe('2')
    expect(run.snapshot().trades.map(trade => trade.effect)).toEqual(['open', 'close'])
    expect(publicTrade(run.state.trades[1]!)).not.toHaveProperty('realizedPnl')
    expect(publicTrade(run.state.trades[1]!)).not.toHaveProperty('entryFee')
  })

  it('全部平仓输出完整周期的金额、双边手续费、毛盈亏和净盈亏', () => {
    const run = scenario()
    run.open('BTCUSDT', '2', '100')
    run.close('BTCUSDT', '110')
    const last = run.state.trades.at(-1)!
    expect(run.snapshot().closedTrades).toEqual([{
      id: last.id, orderId: last.orderId, product: 'usdm', symbol: 'BTCUSDT', side: 'long',
      quantity: '2', entryPrice: '100', exitPrice: '110', amount: '220', fee: '0.84', realizedPnl: '20', netPnl: '19.16',
      openedAt: 1001, closedAt: 1002, actor: owner, closeActor: owner, actors: [owner],
      quantityAsset: 'BTC', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', pnlAsset: 'USDT',
    }])
    expect(run.snapshot().positions).toEqual([])
  })

  it.each([
    ['90', '-20', '0.76', '-20.76'],
    ['100', '0', '0.8', '-0.8'],
  ])('平仓价%s时保留实际净亏损', (price, realizedPnl, fee, netPnl) => {
    const run = scenario()
    run.open('BTCUSDT', '2', '100')
    run.close('BTCUSDT', price)
    expect(run.snapshot().closedTrades).toMatchObject([{ realizedPnl, fee, netPnl }])
  })

  it('多次加仓和减仓归入同一周期，均价按全周期数量加权', () => {
    const run = scenario()
    run.open('BTCUSDT', '2', '100')
    run.close('BTCUSDT', '110', '1')
    run.open('BTCUSDT', '2', '120')
    run.close('BTCUSDT', '130', '1')
    expect(run.snapshot()).toHaveProperty('closedTrades', [])
    run.close('BTCUSDT', '90')
    expect(run.snapshot().closedTrades).toMatchObject([{
      quantity: '4', entryPrice: '110', exitPrice: '105', amount: '420', fee: '1.72', realizedPnl: '-20', netPnl: '-21.72',
      openedAt: 1001, closedAt: 1005,
    }])
  })

  it('空头持仓使用引擎结算的空头盈亏', () => {
    const run = scenario()
    run.open('BTCUSDT', '2', '100', owner, 'short')
    run.close('BTCUSDT', '90')
    expect(run.snapshot().closedTrades).toMatchObject([{ side: 'short', realizedPnl: '20', fee: '0.76', netPnl: '19.24' }])
  })

  it('交错合约独立结束，同合约归零后反向重开形成新周期', () => {
    const run = scenario()
    run.open('BTCUSDT', '1', '100')
    run.open('ETHUSDT', '2', '50')
    run.close('BTCUSDT', '110')
    run.open('BTCUSDT', '3', '120', owner, 'short')
    run.close('BTCUSDT', '100')
    run.close('ETHUSDT', '40')
    for (const trade of run.state.trades) trade.occurredAt = 1000
    expect(run.snapshot().closedTrades).toMatchObject([
      { symbol: 'BTCUSDT', side: 'long', quantity: '1', realizedPnl: '10' },
      { symbol: 'BTCUSDT', side: 'short', quantity: '3', realizedPnl: '60' },
      { symbol: 'ETHUSDT', side: 'long', quantity: '2', realizedPnl: '-20' },
    ])
  })

  it('不同主体加减同一持仓不会拆周期，保留负责人、平仓人和所有参与者', () => {
    const run = scenario()
    const human: PaperActor = { kind: 'human', name: '人工加仓', id: owner.id }
    const closer: PaperActor = { kind: 'agent', name: '代为减仓', id: brandString<PaperActorId>('agent:closer') }
    run.open('BTCUSDT', '1', '100')
    run.open('BTCUSDT', '1', '100', human)
    run.close('BTCUSDT', '110', '0.5', closer)
    run.close('BTCUSDT', '110', '0.5', human)
    run.close('BTCUSDT', '110', undefined, { ...owner, callId: 'close-call' })
    const snapshot = run.snapshot()
    expect(snapshot.closedTrades).toMatchObject([{
      quantity: '2', actor: owner, closeActor: { ...owner, callId: 'close-call' }, actors: [owner, human, closer],
    }])
    snapshot.closedTrades[0]!.actor.name = '页面变更'
    snapshot.closedTrades[0]!.actors[1]!.name = '页面人工变更'
    snapshot.closedTrades[0]!.closeActor.name = '页面平仓变更'
    expect(run.state.trades[0]!.actor.name).toBe('开仓成员')
    expect(run.state.trades[1]!.actor.name).toBe('人工加仓')
    expect(run.state.trades.at(-1)!.actor.name).toBe('开仓成员')
  })

  it('最近历史先聚合完整周期再裁剪，不从最后一笔平仓猜入场成本', () => {
    const run = scenario()
    run.open('ETHUSDT', '1', '100')
    run.close('ETHUSDT', '120')
    run.open('BTCUSDT', '2', '100')
    run.close('BTCUSDT', '110', '1')
    run.close('BTCUSDT', '90')
    const snapshot = run.snapshot(1)
    expect(snapshot.trades).toHaveLength(1)
    expect(snapshot.closedTrades).toMatchObject([{
      symbol: 'BTCUSDT', quantity: '2', entryPrice: '100', exitPrice: '100', amount: '200', fee: '0.8', realizedPnl: '0', netPnl: '-0.8',
    }])
    expect(snapshot.meta.historyTruncated).toBe(true)
    expect(run.snapshot(100).closedTrades).toHaveLength(2)
    expect(run.state.trades).toHaveLength(5)
  })

  it('高精度数量和微小净盈亏保持普通十进制字符串', () => {
    const run = scenario()
    run.open('BTCUSDT', '0.00000000000000000003', '100')
    run.close('BTCUSDT', '101')
    expect(run.snapshot().closedTrades).toMatchObject([{
      quantity: '0.00000000000000000003', entryPrice: '100', exitPrice: '101',
      amount: '0.00000000000000000303', realizedPnl: '0.00000000000000000003', fee: '0.00000000000000000001206', netPnl: '0.00000000000000000001794',
    }])
  })
})
