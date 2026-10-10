/** Host 与浏览器共用的行情入口配置。 */
import z from '@deepseek-ai/schemastery'

/** 独立行情网页的部署地址。 */
export interface Config {
  /** HTTP(S) 地址，必须与 DSH 页面使用不同来源。 */
  marketUrl: string
}

/** 校验并规范化不含用户凭据的 HTTP(S) 行情地址。 */
export const Config: z<Partial<Config>, Config> = z.object({
  marketUrl: z.transform(z.string().required(), (value) => {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username !== '' || url.password !== '') {
      throw new Error('marketUrl 必须是不含用户凭据的 HTTP(S) 地址。')
    }
    return url.href
  }).required(),
})
