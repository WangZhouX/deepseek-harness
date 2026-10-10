/** 免费公开成交、盘口、现货和期权的只读HTTP及取消生命周期。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import {
  AggregateTradesDataError, CandleDataError, DepthDataError,
  type AggregateTradeRequest, type MarketAggregateTradeId, type MarketDepthRequest, type OptionChainRequest, type SpotCandleRequest,
} from '@deepseek-ai/dsh-host-market-binance'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { parseCandleQuery } from './candles-http.ts'

function strict(params: URLSearchParams, allowed: readonly string[]): void {
  for (const name of params.keys()) {
    if (!allowed.includes(name)) throw new Error(`公开行情查询参数不支持：${name}。`)
    if (params.getAll(name).length > 1) throw new Error(`公开行情查询参数不能重复：${name}。`)
  }
}

function integer(raw: string | null, name: string, minimum: number, maximum: number): number {
  const value = Number(raw)
  if (raw === null || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`公开行情查询参数 ${name} 必须为 ${minimum} 到 ${maximum} 之间的整数。`)
  }
  return value
}

function identity(params: URLSearchParams): MarketDepthRequest {
  const product = params.get('product')
  if (product !== 'usdm' && product !== 'coinm') throw new Error('公开行情查询参数 product 必须为 usdm 或 coinm。')
  const symbol = params.get('symbol')
  if (symbol === null || !/^[A-Z0-9_]{1,80}$/.test(symbol)) throw new Error('公开行情查询参数 symbol 必须为1到80位大写字母、数字或下划线。')
  return { product, symbol }
}

/**
 * 校验盘口查询的完整合约身份。
 * @param params - URL查询参数。
 * @returns 不含未知或重复字段的产品与symbol。
 */
export function parseDepthQuery(params: URLSearchParams): MarketDepthRequest {
  strict(params, ['product', 'symbol'])
  return identity(params)
}

/**
 * 校验聚合成交查询，编号与小于一小时的完整时间范围互斥。
 * @param params - URL查询参数。
 * @returns 保留起始编号0与时间0的读取请求。
 */
export function parseAggregateTradeQuery(params: URLSearchParams): AggregateTradeRequest {
  strict(params, ['product', 'symbol', 'startTime', 'endTime', 'fromId'])
  const request = identity(params)
  const fromId = params.get('fromId')
  const startTime = params.get('startTime')
  const endTime = params.get('endTime')
  if (fromId !== null) {
    if (startTime !== null || endTime !== null) throw new Error('公开成交查询的fromId与时间范围不能同时使用。')
    return { ...request, fromId: brandNumber<MarketAggregateTradeId>(integer(fromId, 'fromId', 0, Number.MAX_SAFE_INTEGER)) }
  }
  if (startTime === null && endTime === null) return request
  const start = integer(startTime, 'startTime', 0, Number.MAX_SAFE_INTEGER)
  const end = integer(endTime, 'endTime', 0, Number.MAX_SAFE_INTEGER)
  if (end < start || end - start >= 3600000) throw new Error('公开成交查询结束时间不得早于开始时间，区间必须小于一小时。')
  return { ...request, startTime: start, endTime: end }
}

/**
 * 校验现货K线查询，周期沿用币安原生K线周期。
 * @param params - URL查询参数。
 * @returns 完整现货symbol、周期、数量和可选结束时间。
 */
export function parseSpotCandleQuery(params: URLSearchParams): SpotCandleRequest {
  strict(params, ['symbol', 'interval', 'limit', 'endTime'])
  const query = new URLSearchParams(params)
  query.set('product', 'usdm')
  const { symbol, interval, limit, endTime } = parseCandleQuery(query)
  const request = { symbol, interval, limit }
  return endTime === undefined ? request : { ...request, endTime }
}

/**
 * 校验首版支持的BTC、ETH单一到期日期权查询。
 * @param params - URL查询参数。
 * @returns 显式标的与从1开始的到期日编号。
 */
export function parseOptionChainQuery(params: URLSearchParams): OptionChainRequest {
  strict(params, ['underlying', 'expiryRank'])
  const underlying = params.get('underlying')
  if (underlying !== 'BTC' && underlying !== 'ETH') throw new Error('期权查询参数 underlying 必须为 BTC 或 ETH。')
  return { underlying, expiryRank: integer(params.get('expiryRank'), 'expiryRank', 1, 5) }
}

function json(req: IncomingMessage, res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body))
}

function register<Request>(
  ctx: Context, path: string, parse: (params: URLSearchParams) => Request,
  read: (request: Request, signal: AbortSignal) => Promise<object>,
): void {
  ctx.effect(() => {
    const lifetime = new AbortController()
    const pending = new Set<Promise<void>>()
    const unregister = ctx.webServer.register({ kind: 'exact', path: `/api/market/${path}`, async handler(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' })
        res.end()
        return
      }
      let query: Request
      try {
        // Node HTTP始终提供请求URL。
        query = parse(new URL(req.url as string, 'http://market.local').searchParams)
      } catch (error) {
        json(req, res, 400, { error: (error as Error).message })
        return
      }
      const disconnected = new AbortController()
      const signal = AbortSignal.any([lifetime.signal, disconnected.signal])
      const close = (): void => { if (!res.writableEnded) disconnected.abort(new Error('公开行情请求客户端已断开。')) }
      res.once('close', close)
      const operation = (async (): Promise<void> => {
        try {
          const result = await read(query, signal)
          signal.throwIfAborted()
          json(req, res, 200, result)
        } catch (error) {
          if (disconnected.signal.aborted) return
          if (error instanceof CandleDataError) {
            json(req, res, { disabled: 400, 'not-found': 404, unavailable: 503 }[error.code], { error: error.message })
          } else if (error instanceof DepthDataError || error instanceof AggregateTradesDataError) {
            json(req, res, error.code === 'unsupported' ? 400 : 503, { error: error.message })
          } else {
            ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
            json(req, res, 503, { error: '公开行情暂时无法读取，请稍后重试。' })
          }
        }
      })()
      pending.add(operation)
      try { await operation } finally { pending.delete(operation) }
    } })
    return async () => {
      unregister()
      lifetime.abort(new Error('公开行情网页插件已卸载。'))
      await Promise.all(pending)
    }
  }, `market-web: 公开行情 ${path}`)
}

/**
 * 注册四类免费公开数据，断开取消消费者，卸载等待全部来源收尾。
 * @param ctx - 注入共享行情服务和正式HTTP服务的插件上下文。
 */
export function registerFreeDataHttp(ctx: Context): void {
  register(ctx, 'depth', parseDepthQuery, (request, signal) => ctx.tradingMarket.depth(request, signal))
  register(ctx, 'aggregate-trades', parseAggregateTradeQuery, (request, signal) => ctx.tradingMarket.aggregateTrades(request, signal))
  register(ctx, 'spot-candles', parseSpotCandleQuery, (request, signal) => ctx.tradingMarket.spotCandles(request, signal))
  register(ctx, 'option-chain', parseOptionChainQuery, (request, signal) => ctx.tradingMarket.optionChain(request, signal))
}
