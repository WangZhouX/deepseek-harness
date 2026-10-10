/** 期权同一标的和到期日的元数据与真实OI完整性。 */
import { describe, expect, it } from 'vitest'
import { parseOptionChain, selectOptionExpiry } from '../src/options.ts'

const now = Date.UTC(2026, 9, 10)
const expiry = Date.UTC(2026, 11, 25, 8)
const nextExpiry = Date.UTC(2027, 0, 29, 8)
const contract = { baseAsset: 'BTC', quoteAsset: 'USDT', underlying: 'BTCUSDT', settleAsset: 'USDT' }
const option = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  symbol: 'BTC-261225-85000-C', expiryDate: expiry, side: 'CALL', strikePrice: '85000.000', underlying: 'BTCUSDT', unit: 1,
  quoteAsset: 'USDT', status: 'TRADING', ...fields,
})
const metadata = (symbols: readonly unknown[] = [option()], contracts: readonly unknown[] = [contract]) => ({
  optionContracts: contracts, optionSymbols: symbols,
})
const oi = (fields: Record<string, unknown> = {}) => ({
  symbol: 'BTC-261225-85000-C', sumOpenInterest: '1.5', sumOpenInterestUsd: '124000.5', timestamp: String(now - 1000), ...fields,
})

describe('公开期权链', () => {
  it('选未来升序第n个到期日并输出UTC yyMMdd查询值', () => {
    const raw = metadata([option({ symbol: 'BTC-270129-85000-C', expiryDate: nextExpiry }),
      option({ status: 'SETTLING' }), option(), option({ symbol: 'BTC-261225-90000-P', side: 'PUT', strikePrice: '90000' }),
      option({ symbol: 'BTC-260109-85000-C', expiryDate: Date.UTC(2026, 0, 9, 8) }),
      option({ symbol: 'DOGE-261225-1-C', underlying: 'DOGEUSDT', unit: 1000 })])
    expect(selectOptionExpiry('BTC', 1, raw, now)).toEqual({ expiryDate: expiry, expiration: '261225' })
    expect(selectOptionExpiry('BTC', 2, raw, now)).toEqual({ expiryDate: nextExpiry, expiration: '270129' })
    expect(() => selectOptionExpiry('BTC', 3, raw, now)).toThrow()
  })

  it('OI按完整symbol关联，零保留，缺合约保留null，行权价和方向不从OI猜', () => {
    const raw = metadata([option({ symbol: 'BTC-261225-90000-P', side: 'PUT', strikePrice: '90000' }), option()])
    const result = parseOptionChain('BTC', 1, raw, [oi({ sumOpenInterest: '0.0', sumOpenInterestUsd: '0.0' })], now)
    expect(result).toEqual({ underlying: 'BTC', quoteAsset: 'USDT', expiryDate: expiry, observedAt: now,
      contracts: [
        { symbol: 'BTC-261225-85000-C', strike: 85000, side: 'CALL', expiryDate: expiry, unit: 1, openInterest: 0 },
        { symbol: 'BTC-261225-90000-P', strike: 90000, side: 'PUT', expiryDate: expiry, unit: 1, openInterest: null },
      ] })
    expect(parseOptionChain('BTC', 1, raw, [], now).contracts.every(entry => entry.openInterest === null)).toBe(true)
  })

  it('ETH仅使用已确认的unit1，有限数字和数字字符串均接受，不修改原响应', () => {
    const raw = metadata([option({ symbol: 'ETH-261225-3000-C', strikePrice: '3000', underlying: 'ETHUSDT' })],
      [{ ...contract, baseAsset: 'ETH', underlying: 'ETHUSDT' }])
    const interests = [oi({ symbol: 'ETH-261225-3000-C', sumOpenInterest: 2, sumOpenInterestUsd: 6000, timestamp: now })]
    const copy = structuredClone({ raw, interests })
    expect(parseOptionChain('ETH', 1, raw, interests, now).contracts[0]?.openInterest).toBe(2)
    expect({ raw, interests }).toEqual(copy)
  })

  it('同一行权价CALL和PUT按固定次序返回，跨到期日OI不可混入', () => {
    const raw = metadata([option({ symbol: 'BTC-261225-85000-P', side: 'PUT' }), option()])
    expect(parseOptionChain('BTC', 1, raw, [oi()], now).contracts.map(entry => entry.side)).toEqual(['CALL', 'PUT'])
    expect(() => parseOptionChain('BTC', 1, raw, [oi({ symbol: 'BTC-270129-85000-C' })], now)).toThrow()
  })

  it.each(['DOGE', 'XRP', 'BTCUSDT'])('未确认的标的或不同标识不猜OI单位 %s', (underlying) => {
    expect(() => selectOptionExpiry(underlying, 1, metadata(), now)).toThrow()
  })

  it.each([null, [], {}, { optionContracts: null, optionSymbols: [] }, metadata([], [null]), metadata([], []),
    metadata([], [{ ...contract, underlying: 'BTCUSD' }]), metadata([], [{ ...contract, quoteAsset: 'USD' }]),
    metadata([], [{ ...contract, settleAsset: 'BTC' }]), metadata([], [contract, contract]),
    { optionContracts: [contract], optionSymbols: null }, metadata([null]),
  ])('非法或缺失标的元数据拒绝 %j', (value) => {
    expect(() => selectOptionExpiry('BTC', 1, value, now)).toThrow()
  })

  it.each([
    { expiryDate: '1798185600000' }, { expiryDate: -1 }, { expiryDate: Number.MAX_SAFE_INTEGER },
    { symbol: '' }, { symbol: 'BTC-261226-85000-C' }, { symbol: 'BTC-261225-85000-P' }, { symbol: 'ETH-261225-85000-C' },
    { symbol: 'BTC-261225-86000-C' }, { strikePrice: 'NaN' }, { strikePrice: ' 85000 ' }, { strikePrice: '0' },
    { strikePrice: -1 }, { strikePrice: true }, { side: 'BUY' }, { unit: 100 }, { unit: '1' }, { quoteAsset: 'USD' }, { status: null },
  ])('期权日期、代码、方向、行权价与单位必须一致 %j', (fields) => {
    expect(() => selectOptionExpiry('BTC', 1, metadata([option(fields)]), now)).toThrow()
  })

  it('相同symbol元数据不重复累计，所有期权已到期不选择旧期限', () => {
    expect(() => selectOptionExpiry('BTC', 1, metadata([option(), option()]), now)).toThrow()
    expect(() => selectOptionExpiry('BTC', 1, metadata([option()]), expiry)).toThrow()
  })

  it.each([null, {}, [null], [oi({ symbol: 'ETH-261225-85000-C' })], [oi({ symbol: 'BTC-261225-95000-C' })],
    [oi({ sumOpenInterest: '-1' })], [oi({ sumOpenInterest: '' })], [oi({ sumOpenInterest: 'Infinity' })],
    [oi({ sumOpenInterest: null })], [oi({ sumOpenInterest: {} })], [oi({ sumOpenInterestUsd: '-1' })],
    [oi({ timestamp: '1.5' })], [oi({ timestamp: '-1' })], [oi({ timestamp: String(Number.MAX_SAFE_INTEGER + 1) })],
    [oi(), oi()],
  ])('OI外部JSON严格校验，额外合约和重复项不能进入同一期链 %j', (value) => {
    expect(() => parseOptionChain('BTC', 1, metadata(), value, now)).toThrow()
  })
})
