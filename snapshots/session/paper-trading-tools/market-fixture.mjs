/** 确定性时间及公开行情，真实账本仍执行完整撮合与持久化。 */
import assert from 'node:assert/strict'

export const name = 'paper-market-fixture'
export const inject = ['llm', 'agents', 'tools']

/**
 * 替换非确定性输入并核对真实成交、持仓与记录进入模型请求。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 录制快照的Host。
 */
export function apply(ctx) {
  const now = 1788699395000
  ctx.effect(() => {
    const previous = Date.now
    Date.now = () => now
    return () => { Date.now = previous }
  })
  ctx.provide('tradingMarket', {
    async executionQuote({ symbol }) {
      assert.equal(symbol, 'BTCUSDT')
      return {
        symbol, baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
        observedAt: now, exchangeTime: now, markPrice: '50000',
        bids: [{ price: '49999', quantity: '10' }], asks: [{ price: '50000', quantity: '10' }],
        rules: { priceTick: '0.1', minPrice: '0.1', maxPrice: '1000000', quantityStep: '0.001', minQuantity: '0.001',
          maxQuantity: '1000', marketQuantityStep: '0.001', marketMinQuantity: '0.001', marketMaxQuantity: '1000', minNotional: '1' },
      }
    },
  })
  ctx.on('agent/created', ({ agent }) => {
    agent.ctx.tools.restrict({ allow: ['paper_market', 'paper_account', 'paper_order', 'paper_close_position', 'paper_cancel_order', 'paper_records'] })
  })
  ctx.on('llm/stream', async function* (options, next) {
    const results = options.messages.filter(message => message.role === 'tool')
    if (results.length > 0) {
      assert.equal(results[0].isError, false)
      assert.deepEqual(JSON.parse(results[0].content[0].text), {
        symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING',
        observedAt: now, exchangeTime: now, markPrice: '50000',
        bestBid: { price: '49999', quantity: '10' }, bestAsk: { price: '50000', quantity: '10' },
        rules: { priceTick: '0.1', minPrice: '0.1', maxPrice: '1000000', quantityStep: '0.001', minQuantity: '0.001',
          maxQuantity: '1000', marketQuantityStep: '0.001', marketMinQuantity: '0.001', marketMaxQuantity: '1000', minNotional: '1' },
      })
    }
    if (results.length >= 3) {
      assert.equal(results[1].isError, true)
      assert.deepEqual(results[1].content, [{ type: 'text', text: 'Error: 模拟交易工具不支持参数：actor。' }])
      assert.equal(results[2].isError, false)
      assert.equal(JSON.parse(results[2].content[0].text).status, 'filled')
    }
    if (results.length === 5) {
      assert.equal(results[3].isError, false)
      assert.equal(results[4].isError, false)
      const snapshot = JSON.parse(results[3].content[0].text)
      assert.equal(snapshot.account.initialCapital, '1000')
      assert.equal(snapshot.positions.length, 1)
      assert.equal(snapshot.positions[0].actor.kind, 'agent')
      assert.equal(JSON.parse(results[4].content[0].text).records.length, 1)
    }
    yield* next(options)
  })
}
