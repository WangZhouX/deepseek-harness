import { describe, expect, it } from 'vitest'
import { parseMarket } from '../src/parse.ts'

const contract = {
  symbol: 'BTCUSDT', pair: 'BTCUSDT', status: 'TRADING', contractStatus: 'TRADING',
  baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL',
  underlyingType: 'NEW_CATEGORY', underlyingSubType: ['PoW', '指数标签'],
}
const ticker = {
  symbol: 'BTCUSDT', lastPrice: '60000', priceChangePercent: '2.4',
  highPrice: '61000', lowPrice: '59000', volume: '12', quoteVolume: '720000',
  baseVolume: '8', closeTime: 1_800_000_000_000,
}

describe('公开币安行情 JSON', () => {
  it('按产品和完整 symbol 区分永续与交割合约并保留未知分类及多标签', () => {
    const data = parseMarket('usdm', { symbols: [contract, { ...contract, symbol: 'BTCUSDT_261225' }] }, [ticker])
    expect(data.map(row => row.id)).toEqual(['usdm:BTCUSDT', 'usdm:BTCUSDT_261225'])
    expect(data[0]).toMatchObject({ marginAsset: 'USDT', category: 'NEW_CATEGORY', labels: ['PoW', '指数标签'] })
    expect(data[1]?.ticker).toBeNull()
    expect(parseMarket('coinm', { symbols: [contract] }, [ticker])[0]?.id).toBe('coinm:BTCUSDT')
  })

  it.each(['usdm', 'coinm'] as const)('%s 只读取自己的交易状态字段', (product) => {
    const halted = product === 'usdm' ? { ...contract, status: 'SETTLING' } : { ...contract, contractStatus: 'DELIVERED' }
    expect(parseMarket(product, { symbols: [contract, halted] }, [ticker])).toHaveLength(1)
  })

  it('U 本位成交额以 quoteAsset 计价，币本位成交量区分张数和基础资产数量', () => {
    const usdm = parseMarket('usdm', { symbols: [contract] }, [ticker])[0]?.ticker
    const coinm = parseMarket('coinm', { symbols: [{ ...contract, baseAsset: 'BTC', quoteAsset: 'USD', marginAsset: 'BTC' }] }, [ticker])[0]?.ticker
    expect(usdm?.volume).toEqual({ value: 12, unit: 'BTC', kind: 'base-asset' })
    expect(usdm?.quoteVolume).toEqual({ value: 720000, unit: 'USDT', kind: 'quote-asset' })
    expect(usdm?.baseVolume).toBeNull()
    expect(coinm?.volume).toEqual({ value: 12, unit: 'contract', kind: 'contracts' })
    expect(coinm?.baseVolume).toEqual({ value: 8, unit: 'BTC', kind: 'base-asset' })
    expect(coinm?.quoteVolume).toBeNull()
  })

  it.each(['NaN', 'Infinity', '', ' ', '1e9999', null, {}, '12oops', '0x10'])('将非法数值 %j 保留为 null，避免进入涨跌排序', (value) => {
    const result = parseMarket('usdm', { symbols: [contract] }, [{ ...ticker, priceChangePercent: value, lastPrice: value }])
    expect(result[0]?.ticker?.priceChangePercent).toBeNull()
    expect(result[0]?.ticker?.lastPrice).toBeNull()
  })

  it('保留合法零涨跌但拒绝负成交量和非整数时间', () => {
    const result = parseMarket('usdm', { symbols: [contract] }, [{ ...ticker, priceChangePercent: '0', volume: '-1', closeTime: 1.2 }])
    expect(result[0]?.ticker).toMatchObject({ priceChangePercent: 0, volume: null, closeTime: null })
  })

  it('类别缺失时保留 null 和空标签', () => {
    const { underlyingType: _category, underlyingSubType: _labels, ...plain } = contract
    expect(parseMarket('usdm', { symbols: [plain] }, [])[0]).toMatchObject({ category: null, labels: [], ticker: null })
  })

  it.each([
    [null, []], [{}, []], [{ symbols: {} }, []], [{ symbols: [null] }, []],
    [{ symbols: [{ ...contract, baseAsset: 2 }] }, []],
    [{ symbols: [{ ...contract, underlyingSubType: [2] }] }, []],
    [{ symbols: [{ ...contract, status: undefined }] }, []],
    [{ symbols: [contract] }, {}], [{ symbols: [contract] }, [null]],
    [{ symbols: [contract] }, [{ ...ticker, symbol: 2 }]],
  ])('拒绝不完整的外部 JSON，而非伪造成空列表', (exchange, prices) => {
    expect(() => parseMarket('usdm', exchange, prices)).toThrow(/行情响应/)
  })
})
