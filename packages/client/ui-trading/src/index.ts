/** 将已校验的行情地址发布到官方网页注入流程。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Config } from './config.ts'

export { Config } from './config.ts'

/**
 * 向当前 DSH 网页提供独立行情入口的部署配置。
 * @param ctx - 提供网页的 Host 上下文。
 * @param config - 经过 schema 校验的部署地址。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: '__DSH_TRADING_CONFIG__', value: config })
  })
}
