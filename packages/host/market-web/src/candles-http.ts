/** K 线公开 HTTP 查询的参数校验、来源错误映射和请求取消。 */
import type { Context } from '@deepseek-ai/cordis'
import { CandleDataError, type CandleInterval, type CandleRequest } from '@deepseek-ai/dsh-host-market-binance'
import type { ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-host-webserver'

const parameters = new Set(['product', 'symbol', 'interval', 'limit', 'endTime'])
const intervals: readonly CandleInterval[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M']

function integer(raw: string, name: string, minimum: number, maximum: number): number {
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`K线查询参数 ${name} 必须为 ${minimum} 到 ${maximum} 之间的整数。`)
  }
  return value
}

/**
 * 校验 K 线 HTTP 查询，拒绝未知、重复或无效参数。
 * @param params - HTTP 请求 URL 的查询参数。
 * @returns 必含产品和完整 symbol 的查询；默认周期15m、最多500根。
 * @throws 参数未知、重复或无效时抛出中文 Error。
 */
export function parseCandleQuery(params: URLSearchParams): CandleRequest {
  for (const name of params.keys()) {
    if (!parameters.has(name)) throw new Error(`K线查询参数不支持：${name}。`)
    if (params.getAll(name).length > 1) throw new Error(`K线查询参数不能重复：${name}。`)
  }
  const product = params.get('product')
  if (product !== 'usdm' && product !== 'coinm') throw new Error('K线查询参数 product 必须为 usdm 或 coinm。')
  const symbol = params.get('symbol')
  if (symbol === null || !/^[A-Z0-9_]{1,80}$/.test(symbol)) throw new Error('K线查询参数 symbol 必须为1到80位大写字母、数字或下划线。')
  const interval = params.get('interval') ?? '15m'
  if (!intervals.includes(interval as CandleInterval)) throw new Error('K线查询参数 interval 无效。')
  const query: CandleRequest = {
    product, symbol, interval: interval as CandleInterval,
    limit: integer(params.get('limit') ?? '500', 'limit', 1, 500),
  }
  const endTime = params.get('endTime')
  return endTime === null ? query : { ...query, endTime: integer(endTime, 'endTime', 0, Number.MAX_SAFE_INTEGER) }
}

function json(reqMethod: string | undefined, res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(reqMethod === 'HEAD' ? undefined : JSON.stringify(body))
}

/**
 * 通过插件效果注册 K 线只读路由；断开和卸载均取消来源，卸载等待请求收尾。
 * @param ctx - 含公开行情来源和 HTTP 服务的插件上下文。
 */
export function registerCandlesHttp(ctx: Context): void {
  ctx.effect(() => {
    const lifetime = new AbortController()
    const pending = new Set<Promise<void>>()
    const unregister = ctx.webServer.register({
      kind: 'exact', path: '/api/market/candles',
      async handler(req, res) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' })
          res.end()
          return
        }
        let query: CandleRequest
        try {
          // Node HTTP 服务端始终填充请求 URL。
          query = parseCandleQuery(new URL(req.url as string, 'http://market.local').searchParams)
        } catch (error) {
          json(req.method, res, 400, { error: (error as Error).message })
          return
        }
        const disconnected = new AbortController()
        const signal = AbortSignal.any([lifetime.signal, disconnected.signal])
        const close = (): void => {
          if (!res.writableEnded) disconnected.abort(new Error('K线请求客户端已断开。'))
        }
        res.once('close', close)
        const operation = (async (): Promise<void> => {
          try {
            const result = await ctx.tradingMarket.candles(query, signal)
            signal.throwIfAborted()
            json(req.method, res, 200, result)
          } catch (error) {
            if (disconnected.signal.aborted) return
            if (error instanceof CandleDataError) {
              const status = { disabled: 400, 'not-found': 404, unavailable: 503 }[error.code]
              json(req.method, res, status, { error: error.message })
            } else {
              ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
              json(req.method, res, 503, { error: 'K线暂时无法读取，请稍后重试。' })
            }
          }
        })()
        pending.add(operation)
        try {
          await operation
        } finally {
          pending.delete(operation)
        }
      },
    })
    return async () => {
      unregister()
      lifetime.abort(new Error('K线网页插件已卸载。'))
      await Promise.all(pending)
    }
  }, 'market-web: 公开K线接口')
}
