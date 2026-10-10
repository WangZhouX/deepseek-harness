import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import { CandleDataError, parseCandles } from '../src/candles.ts'
import type { MarketContract, MarketContractId } from '../src/types.ts'

const contract: MarketContract = {
  id: brandString<MarketContractId>('usdm:BTCUSDT'), product: 'usdm', symbol: 'BTCUSDT', pair: 'BTCUSDT',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  category: 'COIN', labels: [], ticker: null,
}

function row(openTime = 1000): unknown[] {
  return [openTime, '100', '120', '90', '110', '2', openTime + 999, '210', 3, '1', '100', '0']
}

it('K 线诊断携带可由消费者映射的错误代码', () => {
  const error = new CandleDataError('unavailable', 'K 线暂时不可用')
  expect(error).toBeInstanceOf(Error)
  expect(error.code).toBe('unavailable')
  expect(error.message).toBe('K 线暂时不可用')
})

describe('K 线响应解析', () => {
  it('美元本位保留基础资产成交量与计价资产成交额', () => {
    expect(parseCandles(contract, [row()])).toEqual([{
      openTime: 1000, closeTime: 1999, open: 100, high: 120, low: 90, close: 110,
      volume: { value: 2, unit: 'BTC', kind: 'base-asset' },
      quoteVolume: { value: 210, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
      takerBuyVolume: { value: 1, unit: 'BTC', kind: 'base-asset' },
      takerBuyQuoteVolume: { value: 100, unit: 'USDT', kind: 'quote-asset' },
    }])
  })

  it('币本位保留张数与基础资产成交量，计价成交额保持 null', () => {
    expect(parseCandles({ ...contract, product: 'coinm' }, [row()])[0]).toMatchObject({
      volume: { value: 2, unit: 'contract', kind: 'contracts' },
      baseVolume: { value: 210, unit: 'BTC', kind: 'base-asset' }, quoteVolume: null,
      takerBuyVolume: null, takerBuyQuoteVolume: null,
    })
  })

  it('按开盘时间升序返回，重复时间使用上游最后一根记录', () => {
    const latest = row(1000)
    latest[4] = '115'
    expect(parseCandles(contract, [row(3000), row(1000), row(2000), latest]).map(candle => [candle.openTime, candle.close])).toEqual([
      [1000, 115], [2000, 110], [3000, 110],
    ])
  })

  it('历史没有数据时返回合法空数组', () => {
    expect(parseCandles(contract, [])).toEqual([])
  })

  it('旧记录缺主动买量时保留缺失，不猜测零值', () => {
    expect(parseCandles(contract, [row().slice(0, 8)])[0]).toMatchObject({ takerBuyVolume: null, takerBuyQuoteVolume: null })
  })

  it.each([[9, null], [9, '-1'], [9, 'NaN'], [9, '2.01'], [10, {}], [10, '211']])('拒绝非法或超过总量的主动买量（%s %j）', (index, value) => {
    const input = row()
    input[index] = value
    expect(() => parseCandles(contract, [input])).toThrow('K 线响应')
  })

  it.each([null, {}, [null], [[]], [[1000, '100', '120', '90', '110', '2', 1999]]])('拒绝缺失 K 线记录字段 %j', (input) => {
    expect(() => parseCandles(contract, input)).toThrow('K 线响应')
  })

  it.each([
    [0, '1000'], [0, -1], [0, 1.5], [0, Number.MAX_SAFE_INTEGER + 1],
    [6, 999], [6, null], [1, ''], [1, ' 100 '], [1, true], [1, 'Infinity'], [1, -1],
    [2, '99'], [3, '101'], [4, 'NaN'], [5, '-1'], [7, {}],
  ])('拒绝非法时间、数值或价格范围（字段 %s，值 %j）', (index, value) => {
    const input = row()
    input[index] = value
    expect(() => parseCandles(contract, [input])).toThrow('K 线响应')
  })

  it('接受有限数值字段和零成交量', () => {
    const input = row()
    input[1] = 100
    input[5] = 0
    input[7] = '0'
    input[9] = '0'
    input[10] = 0
    expect(parseCandles(contract, [input])[0]?.volume.value).toBe(0)
  })
})
