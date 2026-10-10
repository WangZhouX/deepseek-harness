import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import { AggregateTradesDataError, parseAggregateTrades } from '../src/trades.ts'
import type { MarketContract, MarketContractId } from '../src/types.ts'

const contract: MarketContract = {
  id: brandString<MarketContractId>('usdm:BTCUSDT'), product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  category: 'COIN', labels: [], ticker: null,
}

function row(): Record<string, unknown> {
  return { a: 10, p: '100', q: '2', nq: '1.5', T: 1999, m: false }
}

describe('美元本位聚合成交解析', () => {
  it('q已包含RPI数量且m为false表示主动买，保留完整合约资产', () => {
    expect(parseAggregateTrades(contract, [row()], 2001)).toEqual({
      product: 'usdm', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', updatedAt: 2001,
      trades: [{ id: 10, price: 100, quantity: 2, time: 1999, buyerMaker: false }],
    })
  })

  it('按聚合成交编号排序去重，相同毫秒的不同编号都保留', () => {
    const raw = [{ ...row(), a: 12, m: true }, row(), { ...row(), a: 11 }, { ...row(), nq: 'invalid ignored subset' }]
    const original = structuredClone(raw)
    expect(parseAggregateTrades(contract, raw, 2001).trades).toEqual([
      { id: 10, price: 100, quantity: 2, time: 1999, buyerMaker: false },
      { id: 11, price: 100, quantity: 2, time: 1999, buyerMaker: false },
      { id: 12, price: 100, quantity: 2, time: 1999, buyerMaker: true },
    ])
    expect(raw).toEqual(original)
  })

  it('接受编号与时间零值、有限数值及指数小数表示', () => {
    expect(parseAggregateTrades(contract, [{ a: 0, p: 1, q: '.5e1', T: 0, m: true }], 1).trades).toEqual([
      { id: 0, price: 1, quantity: 5, time: 0, buyerMaker: true },
    ])
  })

  it('合法空数组表示没有该段成交', () => {
    expect(parseAggregateTrades(contract, [], 2001).trades).toEqual([])
  })

  it('币本位明确拒绝，不把张数当基础资产数量', () => {
    expect(() => parseAggregateTrades({ ...contract, product: 'coinm' }, [row()], 2001)).toThrow(AggregateTradesDataError)
    try { parseAggregateTrades({ ...contract, product: 'coinm' }, [row()], 2001) } catch (error) {
      expect(error).toMatchObject({ code: 'unsupported', name: 'AggregateTradesDataError' })
    }
  })

  it.each([null, {}, 1, 'bad'])('拒绝非数组响应 %j', (raw) => {
    expect(() => parseAggregateTrades(contract, raw, 2001)).toThrow('聚合成交响应字段')
  })

  it.each([null, [], 1, 'bad'].map(value => [value]))('拒绝非对象成交 %j', (value) => {
    expect(() => parseAggregateTrades(contract, [value], 2001)).toThrow('聚合成交响应字段')
  })

  it.each([undefined, null, true, {}, '', ' 1 ', 'NaN', 'Infinity', '0x10', -1, 0, Number.NaN, Infinity])('拒绝非法成交价格或数量 %j', (value) => {
    expect(() => parseAggregateTrades(contract, [{ ...row(), p: value }], 2001)).toThrow('聚合成交响应字段')
    expect(() => parseAggregateTrades(contract, [{ ...row(), q: value }], 2001)).toThrow('聚合成交响应字段')
  })

  it.each([undefined, null, '10', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])('拒绝非法编号或成交时间 %j', (value) => {
    expect(() => parseAggregateTrades(contract, [{ ...row(), a: value }], 2001)).toThrow('聚合成交响应字段')
    expect(() => parseAggregateTrades(contract, [{ ...row(), T: value }], 2001)).toThrow('聚合成交响应字段')
  })

  it.each([undefined, null, 0, 1, 'false', {}])('拒绝非布尔买方挂单标志 %j', (value) => {
    expect(() => parseAggregateTrades(contract, [{ ...row(), m: value }], 2001)).toThrow('聚合成交响应字段')
  })

  it.each([{ p: '101' }, { q: '3' }, { T: 2000 }, { m: true }])('拒绝同编号但成交内容冲突 %j', (changed) => {
    expect(() => parseAggregateTrades(contract, [row(), { ...row(), ...changed }], 2001)).toThrow('聚合成交响应字段')
  })

  it('解析失败携带可传输的中文诊断与类别', () => {
    const error = new AggregateTradesDataError('unavailable', '聚合成交不可用')
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'AggregateTradesDataError', code: 'unavailable', message: '聚合成交不可用' })
  })
})
