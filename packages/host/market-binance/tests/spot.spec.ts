/** 现货完整交易对元数据及真实主动买量解析。 */
import { describe, expect, it } from 'vitest'
import { parseSpotCandles } from '../src/spot.ts'

const info = { symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' }] }
const row = (openTime = 1000): unknown[] => [openTime, '100', '120', '90', '110', '2', openTime + 999, '210', 3, '1', '100', '0']

describe('公开现货K线', () => {
  it('使用元数据提供的资产单位，不把现货包装成合约产品', () => {
    const result = parseSpotCandles('BTCUSDT', info, [row()], 3000)
    expect(result).toEqual({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', updatedAt: 3000,
      candles: [{ openTime: 1000, closeTime: 1999, open: 100, high: 120, low: 90, close: 110,
        volume: { value: 2, unit: 'BTC', kind: 'base-asset' }, quoteVolume: { value: 210, unit: 'USDT', kind: 'quote-asset' }, baseVolume: null,
        takerBuyVolume: { value: 1, unit: 'BTC', kind: 'base-asset' }, takerBuyQuoteVolume: { value: 100, unit: 'USDT', kind: 'quote-asset' } }] })
    expect(result).not.toHaveProperty('product')
  })

  it('资产映射完全使用同一完整symbol的exchangeInfo，不按后缀猜单位', () => {
    const metadata = { symbols: [null, { symbol: 'ABC', status: 'BREAK' },
      { symbol: 'EXACT', status: 'TRADING', baseAsset: 'BASE1', quoteAsset: 'QUOTE2' }] }
    expect(() => parseSpotCandles('EXACT', metadata, [], 0)).toThrow('现货')
    const valid = { symbols: metadata.symbols.slice(1) }
    expect(parseSpotCandles('EXACT', valid, [], 0)).toEqual({ symbol: 'EXACT', baseAsset: 'BASE1', quoteAsset: 'QUOTE2', candles: [], updatedAt: 0 })
  })

  it('真实零主动买量保留，记录去重排序且不修改输入', () => {
    const zero = row()
    zero[5] = '0'; zero[7] = 0; zero[9] = 0; zero[10] = '0'
    const source = [row(3000), zero, row(2000)]
    const original = structuredClone(source)
    const result = parseSpotCandles('BTCUSDT', info, source, 4000)
    expect(result.candles.map(candle => candle.openTime)).toEqual([1000, 2000, 3000])
    expect(result.candles[0]?.takerBuyVolume?.value).toBe(0)
    expect(source).toEqual(original)
  })

  it.each([null, [], {}, { symbols: null }, { symbols: [null] }, { symbols: [] },
    { symbols: [{ symbol: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT' }] },
    { symbols: [{ ...info.symbols[0], status: 'BREAK' }] },
    { symbols: [{ ...info.symbols[0], baseAsset: '' }] },
    { symbols: [{ ...info.symbols[0], quoteAsset: null }] },
    { symbols: [info.symbols[0], info.symbols[0]] },
  ])('缺失、非法、非交易或重复现货合约不猜元数据 %j', (value) => {
    expect(() => parseSpotCandles('BTCUSDT', value, [], 0)).toThrow()
  })

  it.each([[9, '3'], [10, '211'], [9, null], [10, 'NaN']] as const)('主动买量超过总量或非法时拒绝 %s %j', (index, value) => {
    const valueRow = row()
    valueRow[index] = value
    expect(() => parseSpotCandles('BTCUSDT', info, [valueRow], 0)).toThrow()
  })
})
