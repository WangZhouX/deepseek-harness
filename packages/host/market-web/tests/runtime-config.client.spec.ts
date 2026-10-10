// @vitest-environment jsdom
/** 浏览器只接受Host显式提供的完整资源配置。 */
import { afterEach, describe, expect, it } from 'vitest'
import { readIndicatorRuntimeConfig } from '../src/web/runtime-config.ts'

const config = { maxCandles: 10000, warmupCandles: 1000, maxRegions: 80,
  analytics: { maxTrades: 100000, maxTradePages: 20, maxTradeWindowMs: 21600000, maxCells: 4000 } }
function inject(value: unknown): void {
  const meta = document.createElement('meta')
  meta.name = 'market-indicator-config'
  meta.content = JSON.stringify(value)
  document.head.replaceChildren(meta)
}
afterEach(() => { document.head.innerHTML = '' })

describe('指标运行配置', () => {
  it('读取完整配置并保留显式资源值', () => {
    inject(config)
    expect(readIndicatorRuntimeConfig(document)).toEqual(config)
  })
  it('缺失及无效JSON明确失败', () => {
    expect(() => readIndicatorRuntimeConfig(document)).toThrow()
    const meta = document.createElement('meta')
    meta.name = 'market-indicator-config'
    meta.content = '{'
    document.head.append(meta)
    expect(() => readIndicatorRuntimeConfig(document)).toThrow()
  })
  it.each([null, [], 1, 'config', {}, { maxCandles: 10000 }, { maxCandles: 10000, warmupCandles: 1000 }, { ...config, extra: 1 },
    { ...config, maxCandles: '10000' }, { ...config, maxCandles: 999 }, { ...config, maxCandles: 100001 },
    { ...config, maxCandles: 10000.5 }, { ...config, warmupCandles: 199 }, { ...config, warmupCandles: 5001 },
    { ...config, warmupCandles: 1000.5 }, { ...config, maxRegions: 0 }, { ...config, maxRegions: 1001 },
    { ...config, maxRegions: 2.5 }, { ...config, maxCandles: 1000, warmupCandles: 600 },
    { ...config, analytics: undefined }, { ...config, analytics: null }, { ...config, analytics: [] },
    { ...config, analytics: { ...config.analytics, extra: 1 } },
    ...Object.keys(config.analytics).map(key => ({ ...config,
      analytics: Object.fromEntries(Object.entries(config.analytics).filter(([name]) => name !== key)) })),
    ...Object.keys(config.analytics).flatMap(key => [0, -1, 1.5, '1000', Number.MAX_SAFE_INTEGER].map(value => ({ ...config,
      analytics: { ...config.analytics, [key]: value } }))),
  ])('拒绝缺少字段、越界资源及关系无效的配置：%j', (value) => {
    inject(value)
    expect(() => readIndicatorRuntimeConfig(document)).toThrow()
  })
})
