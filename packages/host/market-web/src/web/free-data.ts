/** 指标辅助数据的同源公开HTTP客户端；不携带账户凭据。 */
import type { AggregateTradeRequest, CandleRequest, MarketDepthRequest, OptionChainRequest, SpotCandleRequest } from '@deepseek-ai/dsh-host-market-binance'
import { decodeCandles } from './detail-data.ts'
import type { FreeDataClient } from './free-data-controller.ts'
import { decodeAggregateTrades, decodeDepthHistory, decodeOptionChain, decodeSpotCandles } from './free-data-decode.ts'
import { text } from './locale.ts'

/** 可区分来源不支持与临时HTTP故障的公开数据错误。 */
export class FreeDataRequestError extends Error {
  /**
   * 创建不包含上游正文的中文HTTP诊断。
   * @param status - 本地公开接口的HTTP状态码。
   */
  constructor(readonly status: number) {
    super(`${status === 400 || status === 404 ? text.freeData.unavailable : text.freeData.requestFailed} (${status})`)
    this.name = 'FreeDataRequestError'
  }
}

async function read(path: string, parameters: URLSearchParams, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`api/market/${path}?${parameters}`, { signal, credentials: 'omit' })
  if (!response.ok) {
    try { await response.body?.cancel() }
    catch (_error) { /* 丢弃正文失败时仍保留可分类的HTTP状态。 */ }
    throw new FreeDataRequestError(response.status)
  }
  return response.json()
}
function marketParameters(request: MarketDepthRequest): URLSearchParams {
  return new URLSearchParams({ product: request.product, symbol: request.symbol })
}
function candleParameters(request: SpotCandleRequest): URLSearchParams {
  const result = new URLSearchParams({ symbol: request.symbol, interval: request.interval, limit: String(request.limit) })
  if (request.endTime !== undefined) result.set('endTime', String(request.endTime))
  return result
}
async function depth(request: MarketDepthRequest, signal: AbortSignal) {
  return decodeDepthHistory(await read('depth', marketParameters(request), signal), request)
}
async function aggregateTrades(request: AggregateTradeRequest, signal: AbortSignal) {
  const parameters = marketParameters(request)
  if (request.startTime !== undefined) parameters.set('startTime', String(request.startTime))
  if (request.endTime !== undefined) parameters.set('endTime', String(request.endTime))
  if (request.fromId !== undefined) parameters.set('fromId', String(request.fromId))
  return decodeAggregateTrades(await read('aggregate-trades', parameters, signal), request)
}
async function spotCandles(request: SpotCandleRequest, signal: AbortSignal) {
  return decodeSpotCandles(await read('spot-candles', candleParameters(request), signal), request)
}
async function optionChain(request: OptionChainRequest, signal: AbortSignal) {
  const parameters = new URLSearchParams({ underlying: request.underlying, expiryRank: String(request.expiryRank) })
  return decodeOptionChain(await read('option-chain', parameters, signal), request)
}
async function candles(request: CandleRequest, signal: AbortSignal) {
  const parameters = marketParameters(request)
  parameters.set('interval', request.interval)
  parameters.set('limit', String(request.limit))
  if (request.endTime !== undefined) parameters.set('endTime', String(request.endTime))
  const result = decodeCandles(await read('candles', parameters, signal), request)
  if (result.candles.length > request.limit) throw new Error(text.freeData.invalidResponse)
  return result
}

/** 采集器共享的五类读取器；每次请求由调用方独立持有取消信号。 */
export const freeDataClient: FreeDataClient = { depth, aggregateTrades, spotCandles, optionChain, candles }
