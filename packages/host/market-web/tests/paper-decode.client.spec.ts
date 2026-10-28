/** 模拟账本 JSON 校验与金额展示转换，拒绝缺字段、非法枚举和溢出。 */
import { describe, expect, it } from 'vitest'
import { decodePaperSnapshot } from '../src/web/paper-decode.ts'

const actor = { kind: 'human', name: '交易员', id: 'human:web' }
const account = { name: '练习账户', asset: 'USDT', initialCapital: '10000', balance: '9998.5', equity: '10002.25',
  available: '9500', margin: '498.5', frozen: '0', unrealizedPnl: '3.75', realizedPnl: '-1', fees: '0.5', funding: '0' }
const position = { id: 'p1', product: 'usdm', symbol: 'BTCUSDT', side: 'long', quantity: '0.01', entryPrice: '50000',
  markPrice: '50375', unrealizedPnl: '3.75', margin: '50', leverage: 10, openedAt: 100, actor,
  takeProfit: '60000', stopLoss: null, quantityAsset: 'BTC', priceAsset: 'USDT', marginAsset: 'USDT', pnlAsset: 'USDT' }
const order = { id: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'short', type: 'limit', price: '51000',
  quantity: '0.01', filled: '0', quantityAsset: 'BTC', status: 'new', createdAt: 101, actor, priceAsset: 'USDT', effect: 'open' }
const trade = { id: 't1', orderId: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'short', price: '51000', quantity: '0.01',
  amount: '510', fee: '0.255', occurredAt: 102, actor, quantityAsset: 'BTC', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', effect: 'close' }
const closeActor = { kind: 'agent', name: '平仓成员', id: 'agent:close', agentId: 'close', sessionId: 'close-session', callId: 'close-call' }
const closedTrade = { id: 'c1', orderId: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'long', quantity: '0.01',
  entryPrice: '50000', exitPrice: '51000', amount: '510', fee: '0.505', realizedPnl: '10', netPnl: '9.495',
  openedAt: 100, closedAt: 102, actor, closeActor, actors: [actor, closeActor],
  quantityAsset: 'BTC', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT', pnlAsset: 'USDT' }
const ledger = { id: 'l1', type: 'fee', asset: 'USDT', amount: '-0.255', balance: '9998.5', occurredAt: 102, reference: 't1' }
const risk = { id: 'r1', severity: 'warning', symbol: null, condition: '资金不足', result: '拒绝委托', occurredAt: 103, actor }
const equity = { time: 104, value: '10002.25' }
const contract = { symbol: 'BTCUSDT', pnl: '-1.5', trades: 1 }
const statistics = { netPnl: '2.25', returnPercent: '0.0225', maxDrawdownPercent: '0.01', winRatePercent: '50', closedTrades: 2,
  profitFactor: '1.5', contracts: [contract] }
const policy = { makerFeeRate: '0.0002', takerFeeRate: '0.0005', maxLeverage: 20, marginModel: 'simplified-cross',
  fundingSettlement: false, liquidation: false, limitFillModel: 'sampled-crossing' }
const meta = { revision: 3, asOf: 105, pricingStatus: 'fresh', historyLimit: 100, historyTruncated: false, policy }
const snapshot = { account, positions: [position], orders: [order], trades: [trade], closedTrades: [closedTrade], ledger: [ledger],
  risk: [risk], equity: [equity], statistics, meta }
const invalidMessage = '模拟交易响应格式错误'

function withRow(key: string, value: unknown): unknown { return { ...snapshot, [key]: [value] } }
const sections: readonly [string, Record<string, unknown>, (row: unknown) => unknown][] = [
  ['账户', account, row => ({ ...snapshot, account: row })],
  ['持仓', position, row => withRow('positions', row)], ['委托', order, row => withRow('orders', row)],
  ['成交', trade, row => withRow('trades', row)], ['流水', ledger, row => withRow('ledger', row)],
  ['已结束交易', closedTrade, row => withRow('closedTrades', row)],
  ['风控', risk, row => withRow('risk', row)], ['权益', equity, row => withRow('equity', row)],
  ['统计', statistics, row => ({ ...snapshot, statistics: row })],
  ['合约统计', contract, row => ({ ...snapshot, statistics: { ...statistics, contracts: [row] } })],
  ['主体', actor, row => withRow('positions', { ...position, actor: row })],
  ['平仓主体', actor, row => withRow('closedTrades', { ...closedTrade, closeActor: row })],
  ['交易参与主体', actor, row => withRow('closedTrades', { ...closedTrade, actors: [row] })],
  ['元信息', meta, row => ({ ...snapshot, meta: row })],
  ['规则', policy, row => ({ ...snapshot, meta: { ...meta, policy: row } })],
]

describe('模拟账本 JSON 校验', () => {
  it('完整保留来源编号与可选调用身份，姓名变化不改变来源身份', () => {
    const source = { ...closeActor, rootCallId: 'root-call' }
    const parsed = decodePaperSnapshot({ ...snapshot, positions: [{ ...position, actor: source }],
      orders: [{ ...order, actor: { ...source, name: '新名字' } }] })
    expect(parsed.positions[0]?.actor).toEqual(source)
    expect(parsed.orders[0]?.actor).toEqual({ ...source, name: '新名字' })
  })
  it('转换已结束交易的盈亏金额并保留开平仓主体与原始成交', () => {
    const parsed = decodePaperSnapshot(snapshot)
    expect(parsed.closedTrades).toEqual([{ ...closedTrade, quantity: 0.01, entryPrice: 50000, exitPrice: 51000,
      amount: 510, fee: 0.505, realizedPnl: 10, netPnl: 9.495,
      actor: actor, closeActor: closeActor,
      actors: [actor, closeActor] }])
    expect(parsed.trades).toHaveLength(1)
    expect(parsed.trades[0]).toMatchObject({ id: trade.id, quantity: 0.01, price: 51000 })
  })

  it.each([null, {}, '交易员', [{ ...actor, kind: 'bot' }], [{ ...actor, sessionId: 1 }]].map(value => [value]))(
    '拒绝已结束交易的非法参与主体列表：%j', (actors) => {
      expect(() => decodePaperSnapshot(withRow('closedTrades', { ...closedTrade, actors }))).toThrow(invalidMessage)
    },
  )

  it.each(['1e3', 'NaN', '9'.repeat(400), 1])('拒绝已结束交易的非法净盈亏金额：%j', (netPnl) => {
    expect(() => decodePaperSnapshot(withRow('closedTrades', { ...closedTrade, netPnl }))).toThrow(invalidMessage)
  })

  it('按字段转换普通十进制金额，保留单位、时间和记录身份', () => {
    const parsed = decodePaperSnapshot(snapshot)
    expect(parsed.account).toEqual({ name: '练习账户', asset: 'USDT', initialCapital: 10000, balance: 9998.5, equity: 10002.25,
      available: 9500, margin: 498.5, frozen: 0, unrealizedPnl: 3.75, realizedPnl: -1, fees: 0.5, funding: 0 })
    expect(parsed.positions).toEqual([{ ...position, quantity: 0.01, entryPrice: 50000, markPrice: 50375, unrealizedPnl: 3.75,
      margin: 50, takeProfit: 60000, actor: actor }])
    expect(parsed.orders).toEqual([{ id: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'short', type: 'limit', price: 51000,
      quantity: 0.01, filled: 0, quantityAsset: 'BTC', status: 'new', createdAt: 101, actor: actor, priceAsset: 'USDT' }])
    expect(parsed.trades).toEqual([{ id: 't1', orderId: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'short', price: 51000,
      quantity: 0.01, amount: 510, fee: 0.255, occurredAt: 102, actor: actor,
      quantityAsset: 'BTC', priceAsset: 'USDT', amountAsset: 'USDT', feeAsset: 'USDT' }])
    expect(parsed.ledger).toEqual([{ ...ledger, amount: -0.255, balance: 9998.5 }])
    expect(parsed.risk).toEqual([{ ...risk, actor: actor }])
    expect(parsed.equity).toEqual([{ time: 104, value: 10002.25 }])
    expect(parsed.statistics).toEqual({ netPnl: 2.25, returnPercent: 0.0225, maxDrawdownPercent: 0.01, winRatePercent: 50,
      closedTrades: 2, profitFactor: 1.5, contracts: [{ symbol: 'BTCUSDT', pnl: -1.5, trades: 1 }] })
    expect(parsed.meta).toEqual({ ...meta, policy: { ...policy, makerFeeRate: 0.0002, takerFeeRate: 0.0005 } })
  })

  it('保留空账户、空统计、空记录与允许的可空价格', () => {
    const empty = { account: null, positions: [], orders: [], trades: [], closedTrades: [], ledger: [], risk: [], equity: [],
      statistics: null, meta: { ...meta, pricingStatus: 'empty', historyTruncated: true } }
    expect(decodePaperSnapshot(empty)).toEqual({ ...empty,
      meta: { ...empty.meta, policy: { ...policy, makerFeeRate: 0.0002, takerFeeRate: 0.0005 } } })
    expect(decodePaperSnapshot({ ...snapshot, positions: [{ ...position, side: 'short', takeProfit: null, stopLoss: '40000' }],
      orders: [{ ...order, type: 'market', price: null, status: 'filled', effect: 'close' }],
      risk: [{ ...risk, severity: 'info', symbol: 'BTCUSDT', actor: { ...actor, kind: 'agent', agentId: 'a1', sessionId: 's1', callId: 'c1', rootCallId: 'c0' } }],
      statistics: { ...statistics, profitFactor: null }, meta: { ...meta, pricingStatus: 'stale' } })).toMatchObject({
      positions: [{ takeProfit: null, stopLoss: 40000 }], orders: [{ price: null, status: 'filled' }], statistics: { profitFactor: null },
      risk: [{ symbol: 'BTCUSDT', severity: 'info', actor: { kind: 'agent', name: '交易员' } }], meta: { pricingStatus: 'stale' },
    })
    expect(decodePaperSnapshot({ ...snapshot, orders: [{ ...order, status: 'cancelled' }], ledger: [{ ...ledger, type: 'initial' }, { ...ledger, type: 'realized' }],
      risk: [{ ...risk, severity: 'critical' }] })).toMatchObject({ orders: [{ status: 'cancelled' }], ledger: [{ type: 'initial' }, { type: 'realized' }], risk: [{ severity: 'critical' }] })
  })

  it.each([null, undefined, 1, 'invalid', []])('拒绝非快照对象：%j', (value) => {
    expect(() => decodePaperSnapshot(value)).toThrow(invalidMessage)
  })
  it.each(Object.keys(snapshot))('拒绝快照缺失字段：%s', (key) => {
    expect(() => decodePaperSnapshot({ ...snapshot, [key]: undefined })).toThrow(invalidMessage)
  })
  it.each(['positions', 'orders', 'trades', 'closedTrades', 'ledger', 'risk', 'equity'])('拒绝无效记录列表：%s', (key) => {
    expect(() => decodePaperSnapshot({ ...snapshot, [key]: {} })).toThrow(invalidMessage)
  })

  describe.each(sections)('%s字段', (_name, row, wrap) => {
    it.each(Object.keys(row))('拒绝缺失字段：%s', (key) => {
      expect(() => decodePaperSnapshot(wrap({ ...row, [key]: undefined }))).toThrow(invalidMessage)
    })
    it.each([[], 1, 'invalid'])('拒绝非记录对象：%j', (value) => {
      expect(() => decodePaperSnapshot(wrap(value))).toThrow(invalidMessage)
    })
    it.each(Object.entries(row).filter(([_key, value]) => typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)).map(([key]) => key))(
      '拒绝金额字段的数字类型：%s', (key) => {
        expect(() => decodePaperSnapshot(wrap({ ...row, [key]: 1 }))).toThrow(invalidMessage)
      },
    )
  })

  it.each(['', ' ', ' 1', '1 ', 'NaN', 'Infinity', '-Infinity', '1x', '0x10', '1e3', '.5', '1.', '+1', '01', '--1', '9'.repeat(400), null, 1])(
    '拒绝非普通十进制或有限展示范围的金额：%j', (value) => {
      expect(() => decodePaperSnapshot({ ...snapshot, account: { ...account, balance: value } })).toThrow(invalidMessage)
    },
  )
  it.each([NaN, Infinity, -Infinity, '1', null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('拒绝无效时间、修订号或数量：%j', (value) => {
    expect(() => decodePaperSnapshot({ ...snapshot, meta: { ...meta, revision: value } })).toThrow(invalidMessage)
    expect(() => decodePaperSnapshot(withRow('positions', { ...position, openedAt: value }))).toThrow(invalidMessage)
    expect(() => decodePaperSnapshot(withRow('closedTrades', { ...closedTrade, openedAt: value }))).toThrow(invalidMessage)
    expect(() => decodePaperSnapshot(withRow('closedTrades', { ...closedTrade, closedAt: value }))).toThrow(invalidMessage)
    expect(() => decodePaperSnapshot({ ...snapshot, statistics: { ...statistics, closedTrades: value } })).toThrow(invalidMessage)
  })
  it.each([NaN, Infinity, '10', null, 0, -1])('拒绝无效杠杆：%j', (value) => {
    expect(() => decodePaperSnapshot(withRow('positions', { ...position, leverage: value }))).toThrow(invalidMessage)
    expect(() => decodePaperSnapshot({ ...snapshot, meta: { ...meta, policy: { ...policy, maxLeverage: value } } })).toThrow(invalidMessage)
  })
  it.each([
    { account: { ...account, name: 1 } }, { account: { ...account, asset: 'BTC' } },
    { positions: [{ ...position, id: 1 }] }, { positions: [{ ...position, product: 'coinm' }] }, { positions: [{ ...position, side: 'buy' }] },
    { positions: [{ ...position, takeProfit: '1x' }] }, { positions: [{ ...position, actor: { ...actor, kind: 'bot' } }] },
    { positions: [{ ...position, actor: { ...actor, agentId: 1 } }] }, { positions: [{ ...position, quantityAsset: null }] },
    { orders: [{ ...order, type: 'stop' }] }, { orders: [{ ...order, status: 'partial' }] }, { orders: [{ ...order, effect: 'other' }] },
    { trades: [{ ...trade, effect: 'other' }] }, { ledger: [{ ...ledger, type: 'funding' }] }, { risk: [{ ...risk, severity: 'severe' }] },
    { closedTrades: [{ ...closedTrade, product: 'coinm' }] }, { closedTrades: [{ ...closedTrade, side: 'buy' }] },
    { closedTrades: [{ ...closedTrade, actor: { ...actor, kind: 'bot' } }] }, { closedTrades: [{ ...closedTrade, feeAsset: null }] },
    { closedTrades: [{ ...closedTrade, closeActor: { ...closeActor, rootCallId: 1 } }] },
    { risk: [{ ...risk, symbol: 1 }] }, { statistics: { ...statistics, contracts: {} } },
    { statistics: { ...statistics, profitFactor: Infinity } },
    { meta: null }, { meta: { ...meta, pricingStatus: 'error' } }, { meta: { ...meta, historyLimit: 0 } },
    { meta: { ...meta, historyTruncated: 'false' } }, { meta: { ...meta, policy: { ...policy, marginModel: 'isolated' } } },
    { meta: { ...meta, policy: { ...policy, fundingSettlement: true } } }, { meta: { ...meta, policy: { ...policy, liquidation: true } } },
    { meta: { ...meta, policy: { ...policy, limitFillModel: 'order-book' } } },
  ])('拒绝无效枚举、单位或嵌套字段：%j', (fields) => {
    expect(() => decodePaperSnapshot({ ...snapshot, ...fields })).toThrow(invalidMessage)
  })
})
