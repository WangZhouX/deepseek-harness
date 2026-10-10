/** 独立行情网页消费共享公开快照；不注册工具，不注入 DSH 客户端会话。 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { serveStatic } from '@deepseek-ai/dsh-host-frontend-static'
import type {} from '@deepseek-ai/dsh-host-market-binance'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { parseMarketPageQuery, queryMarketPage } from './query.ts'
import type { MarketPageQuery } from './protocol.ts'
import { registerCandlesHttp } from './candles-http.ts'
import { registerFreeDataHttp } from './free-data-http.ts'

export type { MarketPage, MarketPageQuery, MarketPageView } from './protocol.ts'

/** 行情网页插件名称。 */
export const name = 'market-web'
/** 页面必须等待缓存行情服务和所属 HTTP 服务。 */
export const inject = ['tradingMarket', 'webServer']
/** 独立页面的部署配置。 */
export interface Config {
  /** 浏览器页标题。 */
  title: string
  /** 页面连续两次读取共享快照的间隔，单位毫秒。 */
  refreshIntervalMs: number
  /** 单个指标图表最多保留的 K 线根数。 */
  maxIndicatorCandles: number
  /** 指标计算在可见窗口之前加载的预热 K 线根数。 */
  indicatorWarmupCandles: number
  /** 每项指标保留的区域、事件标记及独立线段数量上限。 */
  maxIndicatorRegions: number
  /** 单个图表最多保留的聚合成交笔数。 */
  maxMarketTrades: number
  /** 单轮逐笔成交回补的最多请求页数。 */
  maxTradePages: number
  /** 逐笔成交回补允许的最大时间范围，单位毫秒。 */
  maxTradeWindowMs: number
  /** 单项足迹、热图或分布图最多绘制的单元数。 */
  maxIndicatorCells: number
}
/** 所有部署参数显式配置，不使用环境隐式默认。 */
export const Config: z<Config> = z.object({
  title: z.string().min(1).required(), refreshIntervalMs: z.number().step(1).min(1000).required(),
  maxIndicatorCandles: z.number().step(1).min(1000).max(100000).required(),
  indicatorWarmupCandles: z.number().step(1).min(200).max(5000).required(),
  maxIndicatorRegions: z.number().step(1).min(1).max(1000).required(),
  maxMarketTrades: z.number().step(1).min(1000).max(1000000).required(),
  maxTradePages: z.number().step(1).min(1).max(100).required(),
  maxTradeWindowMs: z.number().step(1).min(60000).max(172800000).required(),
  maxIndicatorCells: z.number().step(1).min(1).max(100000).required(),
})

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function allowRead(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true
  res.writeHead(405, { allow: 'GET, HEAD' })
  res.end()
  return false
}

function json(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/**
 * 挂载公开行情 HTTP 接口和独立页面，卸载时释放注册。
 * @param ctx - 含行情缓存与 HTTP 服务的插件上下文。
 * @param config - 已校验的页面部署配置。
 */
export function apply(ctx: Context, config: Config): void {
  if (config.indicatorWarmupCandles + 500 > config.maxIndicatorCandles) {
    throw new Error('指标预热 K 线与首屏 500 根 K 线之和不得超过保留上限。')
  }
  registerCandlesHttp(ctx)
  registerFreeDataHttp(ctx)
  const packageRoot = dirname(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-host-market-web/package.json'))
  const distRoot = join(packageRoot, 'lib', 'frontend')
  const distIndex = join(distRoot, 'index.html')
  async function respondSnapshot(res: ServerResponse, query?: MarketPageQuery): Promise<void> {
    try {
      const snapshot = await ctx.tradingMarket.snapshot()
      json(res, 200, query === undefined ? snapshot : queryMarketPage(snapshot, query))
    } catch (error) {
      ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
      json(res, 503, { error: '行情快照暂时无法读取，请稍后重试。' })
    }
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/market/snapshot',
    async handler(req, res) {
      if (allowRead(req, res)) await respondSnapshot(res)
    },
  }), 'market-web: 公开行情接口')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/market/contracts',
    async handler(req, res) {
      if (!allowRead(req, res)) return
      let query: MarketPageQuery
      try {
        query = parseMarketPageQuery(new URL(req.url as string, 'http://market.local').searchParams)
      } catch (error) {
        // 解析器只用 Error 报告参数错误，不将来源故障误报为查询错误。
        json(res, 400, { error: (error as Error).message })
        return
      }
      await respondSnapshot(res, query)
    },
  }), 'market-web: 分页行情接口')
  ctx.effect(() => ctx.webServer.registerFallback(async (req, res) => {
    if (!allowRead(req, res)) return
    // 此处只接收 Node HTTP 服务请求；其 url 必定由服务端填充。
    const pathname = decodeURIComponent(new URL(req.url as string, 'http://market.local').pathname)
    await serveStatic(pathname, res, distRoot, distIndex, () => true, async () => {
      const html = await readFile(distIndex, 'utf8')
      return html.replaceAll('__MARKET_TITLE__', escapeHtml(config.title)).replace('__MARKET_CONFIG__',
        `<meta name="market-refresh-interval" content="${String(config.refreshIntervalMs)}">`
        + `<meta name="market-indicator-config" content="${escapeHtml(JSON.stringify({
          maxCandles: config.maxIndicatorCandles,
          warmupCandles: config.indicatorWarmupCandles,
          maxRegions: config.maxIndicatorRegions,
          analytics: { maxTrades: config.maxMarketTrades, maxTradePages: config.maxTradePages,
            maxTradeWindowMs: config.maxTradeWindowMs, maxCells: config.maxIndicatorCells },
        }))}">`)
    })
  }), 'market-web: 独立页面')
}
