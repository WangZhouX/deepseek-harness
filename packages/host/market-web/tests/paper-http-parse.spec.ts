/** 模拟交易HTTP只接受明确命令与有界历史查询。 */
import { describe, expect, it } from 'vitest'
import { parsePaperCommand, parsePaperDecisionsQuery, parsePaperRecordsQuery } from '../src/paper-http-parse.ts'

const create = { operation: 'create-account', requestId: 'request-1', name: '练习账户', initialCapital: '1000', asset: 'USDT' }
describe('模拟命令解析', () => {
  it('保留十进制文本与幂等编号', () => {
    expect(parsePaperCommand(create)).toEqual(create)
    expect(parsePaperCommand({ operation: 'place-order', requestId: 'market-1', product: 'usdm', symbol: 'BTCUSDT', side: 'short',
      type: 'market', quantity: '0.001', leverage: 1 })).toMatchObject({ type: 'market' })
    expect(parsePaperCommand({ operation: 'place-order', requestId: 'order-1', product: 'usdm', symbol: 'BTCUSDT', side: 'long',
      type: 'limit', quantity: '0.001', leverage: 10, price: '60000.10' })).toMatchObject({ quantity: '0.001' })
  })
  it('接受平仓和撤单', () => {
    expect(parsePaperCommand({ operation: 'close-position', requestId: 'c1', positionId: 'position-1', quantity: '0.1' })).toMatchObject({ quantity: '0.1' })
    expect(parsePaperCommand({ operation: 'close-position', requestId: 'c2', positionId: 'position-1' })).toMatchObject({ positionId: 'position-1' })
    expect(parsePaperCommand({ operation: 'cancel-order', requestId: 'c3', orderId: 'order-1' })).toMatchObject({ orderId: 'order-1' })
  })
  it.each([null, [], 'text', {}, { ...create, actor: { kind: 'agent' } }, { ...create, requestId: '' },
    { ...create, requestId: 'x'.repeat(129) }, { ...create, name: ' ' }, { ...create, name: '字'.repeat(41) },
    { ...create, initialCapital: 1000 }, { ...create, initialCapital: '0' }, { ...create, initialCapital: '-1' },
    { ...create, initialCapital: '1e3' }, { ...create, initialCapital: 'NaN' }, { ...create, initialCapital: '1\n' },
    { ...create, asset: 'BTC' }, { ...create, operation: 'reset' },
  ])('拒绝无效或身份覆盖请求 %j', (value) => { expect(() => parsePaperCommand(value)).toThrow() })
  it.each([
    { product: 'coinm' }, { symbol: 'btcusdt' }, { side: 'buy' }, { type: 'stop' }, { quantity: '0' },
    { leverage: 1.5 }, { leverage: 0 }, { type: 'limit' }, { price: '1' }, { symbol: 'BTCUSDT\n' },
  ])('拒绝无效委托 %j', (patch) => {
    expect(() => parsePaperCommand({ operation: 'place-order', requestId: 'o1', product: 'usdm', symbol: 'BTCUSDT', side: 'long',
      type: 'market', quantity: '0.001', leverage: 10, ...patch })).toThrow()
  })
})
describe('模拟记录查询解析', () => {
  it('要求显式类别与页长，游标透明传递', () => {
    expect(parsePaperRecordsQuery(new URLSearchParams('kind=trades&limit=20&cursor=abc'))).toEqual({ kind: 'trades', limit: 20, cursor: 'abc' })
    expect(parsePaperRecordsQuery(new URLSearchParams('kind=ledger&limit=1'))).toEqual({ kind: 'ledger', limit: 1 })
  })
  it.each(['', 'kind=positions&limit=20', 'kind=orders&limit=0', 'kind=orders&limit=201', 'kind=orders&limit=1.5',
    'kind=orders&limit=1e2', 'kind=orders&limit=20&limit=20', 'kind=orders&limit=20&x=1', 'kind=orders&limit=20&cursor='])
  ('拒绝未知、重复或无界查询 %s', (value) => { expect(() => parsePaperRecordsQuery(new URLSearchParams(value))).toThrow() })
})

describe('模拟决策查询解析', () => {
  it('页长显式提供，游标与筛选参数保持原值', () => {
    expect(parsePaperDecisionsQuery(new URLSearchParams('limit=1'))).toEqual({ limit: 1 })
    expect(parsePaperDecisionsQuery(new URLSearchParams('limit=200&cursor=0&symbol=BTC_USDT&actorId=agent:one&roundId=round-1')))
      .toEqual({ limit: 200, cursor: '0', symbol: 'BTC_USDT', actorId: 'agent:one', roundId: 'round-1' })
    expect(parsePaperDecisionsQuery(new URLSearchParams('limit=2&cursor=9007199254740991')))
      .toEqual({ limit: 2, cursor: '9007199254740991' })
    expect(parsePaperDecisionsQuery(new URLSearchParams({ limit: '1', symbol: 'A'.repeat(80),
      actorId: 'a'.repeat(128), roundId: 'r'.repeat(128) })))
      .toEqual({ limit: 1, symbol: 'A'.repeat(80), actorId: 'a'.repeat(128), roundId: 'r'.repeat(128) })
  })

  it.each(['', 'limit=', 'limit=0', 'limit=201', 'limit=1.5', 'limit=1e2', 'limit=-1',
    'limit=9007199254740992', 'limit=1&kind=orders', 'limit=1&actor=forged', 'limit=1&limit=2',
    'limit=1&cursor=', 'limit=1&cursor=-1', 'limit=1&cursor=1.5', 'limit=1&cursor=1e2',
    'limit=1&cursor=abc', 'limit=1&cursor=01', 'limit=1&cursor=9007199254740992', 'limit=1&cursor=1&cursor=2',
    'limit=1&symbol=', 'limit=1&symbol=btcusdt', 'limit=1&symbol=BTC-USDT', 'limit=1&symbol=A&symbol=B',
    'limit=1&actorId=', 'limit=1&actorId=agent%2Fone', 'limit=1&actorId=a&actorId=b',
    'limit=1&roundId=', 'limit=1&roundId=round%20one', 'limit=1&roundId=a&roundId=b',
  ])('拒绝未知、重复或无效的决策查询：%s', (value) => {
    expect(() => parsePaperDecisionsQuery(new URLSearchParams(value))).toThrow()
  })

  it.each([{ symbol: 'A'.repeat(81) }, { symbol: 'BTCUSDT\n' }, { actorId: 'a'.repeat(129) },
    { actorId: 'agent\n' }, { roundId: 'r'.repeat(129) }, { roundId: 'round\n' },
    { cursor: '1\n' }, { limit: '1\n' }])('拒绝超长或含换行的决策筛选：%j', (patch) => {
    expect(() => parsePaperDecisionsQuery(new URLSearchParams({ limit: '1', ...patch }))).toThrow()
  })
})
