/** JSON 校验覆盖未知市场、缺字段及成交量单位，合法空值不会变成零。 */
import { describe, expect, it } from 'vitest'
import { decodeMarketPage, decodeSnapshot } from '../src/web/decode.ts'

const ticker = {
  lastPrice: 1, priceChangePercent: 2, highPrice: 3, lowPrice: 0.5, closeTime: 123,
  volume: { value: 100, kind: 'contracts', unit: 'contracts' },
  quoteVolume: { value: 1000, kind: 'quote-asset', unit: 'USDT' },
  baseVolume: { value: 0.1, kind: 'base-asset', unit: 'BTC' },
}
const contract = {
  id: 'coinm:BTCUSD_PERP', product: 'coinm', symbol: 'BTCUSD_PERP', pair: 'BTCUSD', baseAsset: 'BTC', quoteAsset: 'USD',
  marginAsset: 'BTC', contractType: 'PERPETUAL', category: null, labels: ['PoW'], ticker,
}
const source = { product: 'coinm', name: 'COIN-M', status: 'ready', lastSuccessfulAt: 123, error: null }
const snapshot = { contracts: [contract], sources: [source], updatedAt: 123 }
const page = { ...snapshot, view: 'contracts', page: 1, pageSize: 50, total: 1, totalPages: 1,
  summary: { total: 1, up: 1, down: 0 },
  options: { products: ['coinm'], categories: ['COIN'], labels: ['PoW'], contractTypes: ['PERPETUAL'], marginAssets: ['BTC'] } }

describe('分页协议校验', () => {
  it('保留当前页与完整市场统计，不把页内数量当成市场总量', () => {
    expect(decodeMarketPage(page)).toEqual(page)
    expect(decodeMarketPage({ ...page, view: 'gainers', pageSize: 20 })).toMatchObject({ view: 'gainers', pageSize: 20 })
    expect(decodeMarketPage({ ...page, view: 'losers', pageSize: 100 })).toMatchObject({ view: 'losers', pageSize: 100 })
  })
  it.each([{ view: 'spot' }, { page: 0 }, { page: null }, { page: 1.5 }, { pageSize: 10 }, { total: -1 },
    { totalPages: 0 }, { totalPages: 2 }, { total: 0 }, { page: 2 },
    { summary: { total: 1, up: null, down: 0 } }, { summary: { total: 1, up: 2, down: 0 } },
    { options: { ...page.options, products: ['spot'] } }, { options: { ...page.options, labels: [1] } }])
  ('拒绝无效分页元数据：%j', (fields) => {
    expect(() => decodeMarketPage({ ...page, ...fields })).toThrow('行情响应格式错误')
  })
})

describe('行情 JSON 接口校验', () => {
  it('保留三类成交量单位、所有来源状态和合法空值', () => {
    expect(decodeSnapshot(snapshot)).toEqual(snapshot)
    const statuses = ['disabled', 'loading', 'ready', 'stale', 'error']
    const sources = statuses.map(status => ({ ...source, status, error: status === 'error' ? '连接失败。' : null }))
    expect(decodeSnapshot({ ...snapshot, sources }).sources.map(row => row.status)).toEqual(statuses)
    const empty = { ...snapshot, updatedAt: null, contracts: [{ ...contract, ticker: null }],
      sources: [{ ...source, lastSuccessfulAt: null }] }
    expect(decodeSnapshot(empty)).toEqual(empty)
    const missingQuote = { ...ticker, lastPrice: null, priceChangePercent: null, highPrice: null, lowPrice: null,
      closeTime: null, volume: null, quoteVolume: null, baseVolume: null }
    expect(decodeSnapshot({ ...snapshot, contracts: [{ ...contract, ticker: missingQuote }] }).contracts[0]?.ticker).toEqual(missingQuote)
  })

  it.each([null, undefined, 1, 'invalid', []])('拒绝非快照对象：%j', (value) => {
    expect(() => decodeSnapshot(value)).toThrow('行情响应格式错误')
  })

  it.each([
    { contracts: null }, { sources: {} }, { updatedAt: '123' }, { updatedAt: Infinity }, { updatedAt: NaN },
    { contracts: [null] }, { sources: [null] },
  ])('拒绝列表、时间或记录格式损坏：%j', (fields) => {
    expect(() => decodeSnapshot({ ...snapshot, ...fields })).toThrow('行情响应格式错误')
  })

  it.each([
    { id: 123 }, { product: 'spot' }, { symbol: null }, { pair: false }, { baseAsset: {} },
    { quoteAsset: [] }, { marginAsset: undefined }, { contractType: null }, { category: 1 },
    { labels: null }, { labels: ['AI', 1] }, { ticker: [] },
  ])('拒绝损坏的合约字段：%j', (fields) => {
    expect(() => decodeSnapshot({ ...snapshot, contracts: [{ ...contract, ...fields }] })).toThrow('行情响应格式错误')
  })

  it.each([
    { lastPrice: undefined }, { lastPrice: '1' }, { lowPrice: -Infinity },
    { volume: { value: null, kind: 'contracts', unit: 'contracts' } },
    { volume: { value: 1, kind: 'unknown', unit: 'BTC' } },
    { volume: { value: 1, kind: 'contracts', unit: 1 } },
    { baseVolume: false }, { quoteVolume: {} },
  ])('拒绝非法报价或计量字段：%j', (fields) => {
    expect(() => decodeSnapshot({ ...snapshot, contracts: [{ ...contract, ticker: { ...ticker, ...fields } }] })).toThrow('行情响应格式错误')
  })

  it.each([{ product: 'unknown' }, { status: null }, { name: 12 }, { error: false }, { lastSuccessfulAt: '123' }])(
    '拒绝损坏的来源状态：%j', (fields) => {
      expect(() => decodeSnapshot({ ...snapshot, sources: [{ ...source, ...fields }] })).toThrow('行情响应格式错误')
    },
  )
})
