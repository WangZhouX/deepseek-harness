import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { parsePaperReceipt, parsePaperState } from '../src/repository-codec.ts'
import { initialState } from '../src/state.ts'
import type { EngineState } from '../src/state.ts'
import type { PaperActor, PaperActorId, PaperReceipt, PaperRecordId, PaperRequestId } from '../src/types.ts'

function receipt(overrides: Partial<PaperReceipt> = {}): PaperReceipt {
  return {
    operation: 'place-order',
    requestId: brandString<PaperRequestId>('request-1'),
    recordId: brandString<PaperRecordId>('order-1'),
    revision: 1,
    status: 'filled',
    replayed: false,
    ...overrides,
  }
}

const actor: PaperActor = {
  kind: 'agent', name: '策略智能体', id: brandString<PaperActorId>('agent-1'),
  agentId: 'agent-1', sessionId: 'session-1', callId: 'call-1', rootCallId: 'root-1',
}
const recordId = brandString<PaperRecordId>('record-1')

function state(): EngineState {
  return {
    version: 1, revision: 4, sequence: 8, updatedAt: 20, peakEquity: '1002', maxDrawdownPercent: '0.02', equityTruncated: false,
    account: { id: recordId, name: '共享账户', asset: 'USDT', initialCapital: '1000', balance: '999.8', createdAt: 1 },
    positions: [{
      id: recordId, product: 'usdm', symbol: 'BTCUSDT', side: 'long', quantity: '0.002',
      entryPrice: '50000', markPrice: '51000', unrealizedPnl: '2', margin: '50', leverage: 2,
      openedAt: 3, actor, takeProfit: null, stopLoss: '45000', quantityAsset: 'BTC', priceAsset: 'USDT',
      marginAsset: 'USDT', pnlAsset: 'USDT', entryNotional: '100', entryFees: '0.2', markObservedAt: 19,
    }],
    orders: [{
      id: recordId, product: 'usdm', symbol: 'BTCUSDT', side: 'long', type: 'limit', price: '50000',
      quantity: '0.002', filled: '0', quantityAsset: 'BTC', status: 'new', createdAt: 3, actor,
      priceAsset: 'USDT', effect: 'open', leverage: 2, reservedMargin: '50', reservedFee: '0.1',
    }],
    trades: [{
      id: recordId, orderId: recordId, product: 'usdm', symbol: 'BTCUSDT', side: 'long', price: '50000',
      quantity: '0.002', amount: '100', fee: '0.2', occurredAt: 3, actor, quantityAsset: 'BTC',
      priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', effect: 'open', realizedPnl: null, entryFee: null,
    }],
    ledger: [{ id: recordId, type: 'fee', asset: 'USDT', amount: '-0.2', balance: '999.8', occurredAt: 3, reference: 'trade-1' }],
    risk: [{ id: recordId, severity: 'warning', symbol: null, condition: '简化规则', result: '已提示', occurredAt: 3, actor }],
    equity: [{ time: 20, value: '1001.8' }],
  }
}

function replace(value: unknown, path: readonly string[], replacement: unknown): unknown {
  const [key, ...remaining] = path
  if (key === undefined) return replacement
  if (Array.isArray(value)) {
    return value.map((entry: unknown, index) => String(index) === key ? replace(entry, remaining, replacement) : entry)
  }
  if (typeof value !== 'object' || value === null) throw new Error('测试字段不存在')
  const source: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return { ...source, [key]: replace(source[key], remaining, replacement) }
}

function damaged(path: string, replacement: unknown): unknown {
  return replace(state(), path.split('.'), replacement)
}

describe('持久化回执解码', () => {
  it('重建已提交回执且不保留源对象引用', () => {
    const stored = receipt()
    const parsed = parsePaperReceipt(stored)
    expect(parsed).toEqual(stored)
    expect(parsed).not.toBe(stored)
  })

  it.each([
    null,
    [],
    { ...receipt(), extra: true },
    { ...receipt(), operation: 'other' },
    { ...receipt(), requestId: '' },
    { ...receipt(), recordId: ' order-1' },
    { ...receipt(), revision: 0 },
    { ...receipt(), revision: 1.5 },
    { ...receipt(), revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...receipt(), status: 'created' },
    { ...receipt(), replayed: 'false' },
  ])('拒绝损坏回执 %#', (value) => {
    expect(() => parsePaperReceipt(value)).toThrow(/持久化.*无效/u)
  })

  it.each([
    receipt({ operation: 'create-account', status: 'created' }),
    receipt({ operation: 'place-order', status: 'new', replayed: true }),
    receipt({ operation: 'close-position', status: 'filled' }),
    receipt({ operation: 'cancel-order', status: 'cancelled' }),
  ])('接受已声明操作的对应状态 %#', (value) => {
    expect(parsePaperReceipt(value)).toEqual(value)
  })
})

describe('持久化账本解码', () => {
  it('保留空账户与完整精度并重建所有嵌套对象', () => {
    expect(parsePaperState(initialState(0))).toEqual(initialState(0))
    const stored = state()
    const parsed = parsePaperState(stored)
    expect(parsed).toEqual(stored)
    expect(parsed.account).not.toBe(stored.account)
    expect(parsed.positions[0]).not.toBe(stored.positions[0])
    expect(parsed.positions[0]?.actor).not.toBe(stored.positions[0]?.actor)
  })

  it('接受负现金、已平仓损益、零费率及未省略的可选字段', () => {
    const stored = state()
    if (!stored.account) throw new Error('测试账户不存在')
    stored.account.balance = '-0.000000000000000000000000001'
    const position = stored.positions[0]
    const order = stored.orders[0]
    const trade = stored.trades[0]
    const risk = stored.risk[0]
    if (!position || !order || !trade || !risk) throw new Error('测试记录不存在')
    position.side = 'short'
    position.takeProfit = '49000'
    position.stopLoss = null
    position.actor = { kind: 'human', name: '用户', id: brandString<PaperActorId>('human-1') }
    order.type = 'market'
    order.price = null
    order.status = 'filled'
    order.filled = order.quantity
    order.reservedMargin = '0'
    order.reservedFee = '0'
    order.effect = 'close'
    trade.realizedPnl = '-1.25'
    trade.entryFee = '0.1'
    trade.fee = '0'
    trade.effect = 'close'
    risk.severity = 'critical'
    risk.symbol = 'BTCUSDT'
    stored.ledger = [
      { id: recordId, type: 'initial', asset: 'USDT', amount: '1000', balance: '1000', occurredAt: 1, reference: 'account-1' },
      { id: recordId, type: 'realized', asset: 'USDT', amount: '-1.25', balance: '-1.25', occurredAt: 3, reference: 'trade-1' },
    ]
    expect(parsePaperState(stored)).toEqual(stored)
  })

  it.each([
    ['version', 0], ['version', 2], ['version', '1'], ['revision', -1], ['sequence', 0.1],
    ['updatedAt', Infinity], ['peakEquity', '-1'], ['maxDrawdownPercent', '-0.1'], ['equityTruncated', 0],
    ['account', []], ['account.name', ''], ['account.asset', 'BTC'],
    ['account.initialCapital', '0'], ['account.initialCapital', '-1'], ['account.balance', 1000],
    ['positions', {}], ['positions.0.id', ''], ['positions.0.product', 'coinm'],
    ['positions.0.quantity', '0'], ['positions.0.entryPrice', '0'], ['positions.0.margin', '-1'],
    ['positions.0.leverage', 0], ['positions.0.entryFees', '-0.1'], ['positions.0.markObservedAt', -1], ['positions.0.takeProfit', '-1'],
    ['positions.0.stopLoss', undefined], ['positions.0.actor.kind', 'service'],
    ['positions.0.actor.id', ' '], ['positions.0.actor.callId', null], ['positions.0.quantityAsset', ''],
    ['orders.0.type', 'stop'], ['orders.0.status', 'partial'], ['orders.0.filled', '-1'],
    ['orders.0.filled', '0.003'], ['orders.0.status', 'filled'], ['orders.0.price', null], ['orders.0.reservedFee', '-0.1'],
    ['trades.0.amount', '0'], ['trades.0.fee', '-0.1'], ['trades.0.orderId', null],
    ['trades.0.realizedPnl', 'NaN'], ['trades.0.entryFee', '-0.1'], ['ledger.0.type', 'funding'], ['ledger.0.amount', '0.2'],
    ['risk.0.severity', 'fatal'], ['risk.0.symbol', ''], ['risk.0.condition', ''],
    ['equity.0.time', -1], ['equity.0.value', undefined], ['unexpected', true],
    ['positions.0.unexpected', true],
  ])('拒绝损坏字段 %s = %s', (path, replacement) => {
    expect(() => parsePaperState(damaged(path, replacement))).toThrow(/持久化.*无效/u)
  })

  it.each([
    'NaN', 'Infinity', '-Infinity', '1e3', '+1', ' 1', '1 ', '1\n', '1\r', '01', '.1', '1.', '', '1_000', '-0.1',
  ])('拒绝本金的非法十进制文本 %s', (value) => {
    expect(() => parsePaperState(damaged('account.initialCapital', value))).toThrow(/initialCapital/u)
  })

  it('拒绝未入金的初始流水', () => {
    const stored = state()
    stored.ledger = [{ id: recordId, type: 'initial', asset: 'USDT', amount: '0', balance: '0', occurredAt: 1, reference: 'account-1' }]
    expect(() => parsePaperState(stored)).toThrow(/ledger.*amount/u)
  })

  it.each([null, [], 1, 'state'])('拒绝非对象的根状态 %s', (value) => {
    expect(() => parsePaperState(value)).toThrow(/持久化.*无效/u)
  })
})
