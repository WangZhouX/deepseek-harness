import { describe, expect, it } from 'vitest'
import type { MarketContract, MarketSnapshot } from '@deepseek-ai/dsh-host-market-binance'
import { decodeSnapshot } from '../src/web/decode.ts'
import { deriveMarket, formatAmount, initialFilters } from '../src/web/view.ts'

function contract(symbol: string, change: number | null, overrides: Partial<MarketContract> = {}): MarketContract {
  const row = decodeSnapshot({
    updatedAt: 1,
    sources: [],
    contracts: [{
      id: `usdm:${symbol}`, product: 'usdm', symbol, pair: symbol, baseAsset: symbol.slice(0, -4),
      quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', category: 'COIN', labels: ['AI', 'L1'],
      ticker: { lastPrice: 1, priceChangePercent: change, highPrice: null, lowPrice: null,
        volume: null, quoteVolume: null, baseVolume: null, closeTime: 1 },
    }],
  }).contracts[0]
  if (row === undefined) throw new Error('缺少测试合约。')
  return { ...row, ...overrides }
}

function snapshot(contracts: readonly MarketContract[]): MarketSnapshot {
  return { contracts, sources: [], updatedAt: 1 }
}

describe('行情筛选与排行', () => {
  it('对完整合约分别排行，排除零涨幅与缺失报价', () => {
    const view = deriveMarket(snapshot([
      contract('AUSDT', 2), contract('BUSDT', 10), contract('CUSDT', -2), contract('DUSDT', -12),
      contract('EUSDT', 0), contract('FUSDT', null), contract('GUSDT', 5, { ticker: null }),
      contract('AUSDT_260925', 3, { contractType: 'CURRENT_QUARTER' }),
    ]), initialFilters)
    expect(view.gainers.map(row => row.symbol)).toEqual(['BUSDT', 'AUSDT_260925', 'AUSDT'])
    expect(view.losers.map(row => row.symbol)).toEqual(['DUSDT', 'CUSDT'])
    expect(view.contracts).toHaveLength(8)
  })

  it('组合产品、原始多标签、结算币、类型及不区分大小写的搜索', () => {
    const rows = [contract('BTCUSDT', 1), contract('BTCUSDC', 3, { marginAsset: 'USDC' }), contract('BTCUSD_PERP', 4, { product: 'coinm', category: '未知类别', labels: ['新标签'] })]
    const input = snapshot(rows)
    expect(deriveMarket(input, { ...initialFilters, search: 'btc', label: 'AI', marginAsset: 'USDC', contractType: 'PERPETUAL', product: 'usdm' }).contracts.map(row => row.symbol)).toEqual(['BTCUSDC'])
    expect(deriveMarket(input, { ...initialFilters, category: '未知类别', label: '新标签' }).contracts.map(row => row.symbol)).toEqual(['BTCUSD_PERP'])
    expect(deriveMarket(input, { ...initialFilters, search: 'missing' }).contracts).toEqual([])
  })

  it('榜单随筛选变化并限制十条', () => {
    const input = snapshot(Array.from({ length: 15 }, (_, index) => contract(`C${String(index)}USDT`, index + 1)))
    expect(deriveMarket(input, initialFilters).gainers).toHaveLength(10)
    expect(deriveMarket(input, { ...initialFilters, search: 'C1' }).gainers.map(row => row.symbol)).toEqual(['C14USDT', 'C13USDT', 'C12USDT', 'C11USDT', 'C10USDT', 'C1USDT'])
  })

  it('保留合约张数、计价币和基础币单位，不显示伪造零值', () => {
    expect(formatAmount(null)).toBe('—')
    expect(formatAmount({ value: 1234, unit: 'contracts', kind: 'contracts' })).toBe('1,234 张')
    expect(formatAmount({ value: 12.5, unit: 'BTC', kind: 'base-asset' })).toBe('12.5 BTC')
    expect(formatAmount({ value: 2500, unit: 'USDC', kind: 'quote-asset' })).toBe('2,500 USDC')
  })
})

describe('HTTP JSON 解析', () => {
  it('拒绝非法产品、状态、非有限数字和缺失字段', () => {
    const valid = snapshot([contract('BTCUSDT', 1)])
    expect(decodeSnapshot(JSON.parse(JSON.stringify(valid)))).toEqual(valid)
    expect(() => decodeSnapshot({ ...valid, contracts: [{ ...valid.contracts[0], product: 'fake' }] })).toThrow('行情响应格式错误')
    expect(() => decodeSnapshot({ ...valid, sources: [{ product: 'usdm', name: 'USDⓈ-M', status: 'fake', lastSuccessfulAt: null, error: null }] })).toThrow('行情响应格式错误')
    expect(() => decodeSnapshot({ ...valid, updatedAt: Infinity })).toThrow('行情响应格式错误')
    expect(() => decodeSnapshot({ contracts: [], sources: [] })).toThrow('行情响应格式错误')
  })
})
