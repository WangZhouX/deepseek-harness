/** 执行报价测试使用公开响应字段和超出双精度的小数。 */
export function executionExchangeInfo() {
  return { symbols: [{
    symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '0.00000001', maxPrice: '999999999999999999.00', tickSize: '0.00000001' },
      { filterType: 'LOT_SIZE', minQty: '0.00000001', maxQty: '1000.00', stepSize: '0.00000001' },
      { filterType: 'MARKET_LOT_SIZE', minQty: '0.00000001', maxQty: '100.00', stepSize: '0.00000001' },
      { filterType: 'MIN_NOTIONAL', notional: '5.00' },
    ],
  }] }
}

/** 双侧盘口保留原始小数，测试排序而非依赖上游顺序。 */
export function executionDepth() {
  return { T: 1000, bids: [['99.000000000000000001', '2.000'], ['99.000000000000000002', '3.000']],
    asks: [['101.000000000000000002', '4.000'], ['101.000000000000000001', '5.000']] }
}

/** 标记价时间与盘口时间独立，执行报价明确采用标记价时间。 */
export function executionPremiumIndex() {
  return { symbol: 'BTCUSDT', markPrice: '100.000000000000000001', time: 1100 }
}
