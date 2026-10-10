import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import { DepthDataError, parseDepth } from '../src/depth.ts'
import type { MarketContract, MarketContractId } from '../src/types.ts'

const contract: MarketContract = {
  id: brandString<MarketContractId>('usdm:BTCUSDT'), product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  category: 'COIN', labels: [], ticker: null,
}

function response(): Record<string, unknown> {
  return { lastUpdateId: 14, E: 2000, T: 1999, bids: [['98', '2'], ['99', '3']], asks: [['102', '4'], ['101', '5']] }
}

describe('美元本位普通盘口解析', () => {
  it('保留更新身份和资产单位，按可成交方向排序且不修改原响应', () => {
    const raw = response()
    const original = structuredClone(raw)
    expect(parseDepth(contract, raw, 2001)).toEqual({
      product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', observedAt: 2001,
      exchangeTime: 1999, updateId: 14,
      bids: [{ price: 99, quantity: 3 }, { price: 98, quantity: 2 }],
      asks: [{ price: 101, quantity: 5 }, { price: 102, quantity: 4 }],
    })
    expect(raw).toEqual(original)
  })

  it('接受有限数值和指数小数表示，不补造缺失交易所时间', () => {
    expect(parseDepth(contract, { lastUpdateId: 0, E: 99, bids: [[1, '.5']], asks: [['2e0', '+1.0']] }, 100)).toEqual({
      product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', observedAt: 100,
      exchangeTime: null, updateId: 0, bids: [{ price: 1, quantity: 0.5 }], asks: [{ price: 2, quantity: 1 }],
    })
    expect(parseDepth(contract, { ...response(), T: null }, 2001).exchangeTime).toBeNull()
  })

  it('合法空盘口及单侧盘口保持空数组', () => {
    expect(parseDepth(contract, { lastUpdateId: 1, bids: [], asks: [] }, 10).bids).toEqual([])
    expect(parseDepth(contract, { lastUpdateId: 1, bids: [], asks: [['2', '1']] }, 10).asks).toEqual([{ price: 2, quantity: 1 }])
    expect(parseDepth(contract, { lastUpdateId: 1, bids: [['1', '1']], asks: [] }, 10).asks).toEqual([])
  })

  it('币本位明确拒绝，不猜测合约面值', () => {
    expect(() => parseDepth({ ...contract, product: 'coinm' }, response(), 2001)).toThrow(DepthDataError)
    try { parseDepth({ ...contract, product: 'coinm' }, response(), 2001) } catch (error) {
      expect(error).toMatchObject({ code: 'unsupported', name: 'DepthDataError' })
    }
  })

  it.each([null, [], 1, 'bad'].map(value => [value]))('拒绝非对象响应 %j', (raw) => {
    expect(() => parseDepth(contract, raw, 2001)).toThrow('盘口响应字段')
  })

  it.each([
    { bids: null }, { asks: {} }, { bids: [null] }, { asks: [{}] }, { bids: [['99']] }, { asks: [['101', '1', 'extra']] },
  ])('拒绝缺失价档和非二元价档 %j', (fields) => {
    expect(() => parseDepth(contract, { ...response(), ...fields }, 2001)).toThrow('盘口响应字段')
  })

  it.each([undefined, null, true, {}, '', ' 1 ', 'NaN', 'Infinity', '0x10', -1, 0, Number.NaN, Infinity, '-0.5'])('拒绝非法价格或挂单量 %j', (value) => {
    expect(() => parseDepth(contract, { ...response(), bids: [[value, '1']] }, 2001)).toThrow('盘口响应字段')
    expect(() => parseDepth(contract, { ...response(), asks: [['101', value]] }, 2001)).toThrow('盘口响应字段')
  })

  it.each([undefined, null, '14', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])('拒绝不安全的更新编号 %j', (value) => {
    expect(() => parseDepth(contract, { ...response(), lastUpdateId: value }, 2001)).toThrow('盘口响应字段')
  })

  it.each(['1999', -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('拒绝存在但无效的交易所时间 %j', (value) => {
    expect(() => parseDepth(contract, { ...response(), T: value }, 2001)).toThrow('盘口响应字段')
  })

  it('拒绝同一侧的重复价格，不能把完整快照当增量累计', () => {
    expect(() => parseDepth(contract, { ...response(), bids: [['99', '1'], ['99.0', '2']] }, 2001)).toThrow('盘口响应字段')
    expect(() => parseDepth(contract, { ...response(), asks: [['101', '1'], ['101', '1']] }, 2001)).toThrow('盘口响应字段')
  })

  it.each(['99', '98'])('拒绝交叉或锁定的双侧盘口，卖一为%s', (ask) => {
    expect(() => parseDepth(contract, { ...response(), asks: [[ask, '1']] }, 2001)).toThrow('盘口响应字段')
  })

  it('解析失败携带可传输的中文诊断与类别', () => {
    const error = new DepthDataError('unavailable', '盘口不可用')
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'DepthDataError', code: 'unavailable', message: '盘口不可用' })
  })
})
