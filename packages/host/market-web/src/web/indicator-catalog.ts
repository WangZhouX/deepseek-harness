/** 指标目录的可用条件、默认参数与样式。 */
import type { IndicatorInstance, IndicatorKind } from '../indicators/types.ts'
import { indicatorMetadata } from '../indicators/metadata.ts'
import { catalogText, classicDeferredText, classicDescriptionText, featuredAliases, featuredDescriptionText, indicatorText } from './locales/indicators.ts'

/** 完整目录中的一个入口；未开放项不创建计算实例。 */
export interface IndicatorDefinition {
  /** 可用入口id等于kind；不可用入口保留目录独立标识。 */
  readonly id: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly category: 'featured' | 'classic'
  readonly kind: IndicatorKind | null
  readonly availability: 'available' | 'implementation' | 'rules' | 'data'
  readonly reason: string | null
  readonly description: string | null
  readonly placement: 'overlay' | 'pane' | null
  readonly algorithmVersion: 1 | null
}
const featured: Readonly<Partial<Record<string, IndicatorKind>>> = {
  supertrend: 'supertrend', vwap: 'vwap', fvg: 'fvg', chandelier: 'chandelier',
  'previous-levels': 'previous-levels', 'higher-candles': 'higher-candles',
  'ut-bot': 'ut-bot', alphatrend: 'alphatrend', halftrend: 'halftrend', 'pivot-supertrend': 'pivot-supertrend',
  'support-resistance': 'support-resistance', 'indicator-divergence': 'indicator-divergence', 'trendline-breakout': 'trendline-breakout',
  dow: 'dow', 'sweep-reversal': 'sweep-reversal', patterns: 'patterns', 'opening-range': 'opening-range', 'key-levels': 'key-levels',
  'futures-net-inflow': 'futures-net-inflow', 'cvd-divergence': 'cvd-divergence', 'multi-timeframe-structure': 'multi-timeframe-structure',
  'swing-volume-profile': 'swing-volume-profile', footprint: 'footprint', 'footprint-statistics': 'footprint-statistics',
  'large-orders': 'large-orders', 'spot-net-inflow': 'spot-net-inflow', tpo: 'tpo', 'orderbook-profile': 'orderbook-profile',
  'liquidity-heatmap': 'liquidity-heatmap', 'limit-order-heatmap': 'limit-order-heatmap',
  'large-order-net-positions': 'large-order-net-positions', 'max-pain': 'max-pain', 'smt-divergence': 'smt-divergence',
}
const requiresData = new Set([
  'swing-volume-profile', 'footprint', 'footprint-statistics', 'large-orders', 'daily-position-profile', 'position-profile',
  'futures-net-inflow', 'spot-net-inflow', 'oi-delta-profile', 'tpo', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap',
  'oi-cvd-map', 'liquidation-heatmap', 'liquidation-map', 'historical-liquidations', 'liquidation-levels', 'max-pain',
  'large-order-net-positions', 'hyperliquid-whales', 'cvd-divergence', 'opening-range', 'smt-divergence',
])
const classic = ['td', 'volume', 'macd', 'ma', 'ema', 'boll', 'kdj', 'rsi', 'atr', 'obv', 'bbi', 'hma', 'gmma', 'sma',
  'cci', 'mfi', 'wr', 'dmi', 'stoch-rsi', 'skdj', 'atr-channel', 'zigzag', 'intraday-breakout', 'multi-confirmation',
  'bs-channel', 'nw-envelope', 'grid', 'mtf-supertrend', 'keltner', 'sar', 'donchian', 'linreg-channel', 'ichimoku',
  'pivots', 'auto-fibonacci', 'elliott', 'adx', 'ao', 'roc', 'volume-ratio', 'cmf', 'fisher', 'squeeze', 'wavetrend',
  'smi-ergodic', 'tma', 'vix-fix', 'mtf-macd', 'qqe', 'vfi', 'volume-surprise'] as const
const defaults: Readonly<Record<IndicatorKind, IndicatorInstance>> = {
  volume: { kind: 'volume', parameters: {}, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  ma: { kind: 'ma', parameters: { period1: 5, period2: 10, period3: 20 }, visible: true, lineWidth: 2,
    colors: ['#e6a23c', '#9b6dff', '#2962ff'] },
  ema: { kind: 'ema', parameters: { period1: 12, period2: 26 }, visible: true, lineWidth: 2, colors: ['#e6a23c', '#2962ff'] },
  boll: { kind: 'boll', parameters: { period: 20, multiplier: 2 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  macd: { kind: 'macd', parameters: { fast: 12, slow: 26, signal: 9 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#109e7c', '#e84d64'] },
  kdj: { kind: 'kdj', parameters: { period: 9, k: 3, d: 3 }, visible: true, lineWidth: 2, colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  rsi: { kind: 'rsi', parameters: { period: 14 }, visible: true, lineWidth: 2, colors: ['#9b6dff'] },
  atr: { kind: 'atr', parameters: { period: 14 }, visible: true, lineWidth: 2, colors: ['#e6a23c'] },
  obv: { kind: 'obv', parameters: {}, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  vwap: { kind: 'vwap', parameters: {}, visible: true, lineWidth: 2, colors: ['#e6a23c'] },
  supertrend: { kind: 'supertrend', parameters: { period: 10, multiplier: 3 }, visible: true, lineWidth: 2, colors: ['#109e7c'] },
  fvg: { kind: 'fvg', parameters: {}, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  chandelier: { kind: 'chandelier', parameters: { period: 22, multiplier: 3 }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  'previous-levels': { kind: 'previous-levels', parameters: { period: '1d' }, visible: true, lineWidth: 2, colors: ['#e84d64', '#109e7c'] },
  'higher-candles': { kind: 'higher-candles', parameters: { period: '1d' }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  bbi: { kind: 'bbi', parameters: { period1: 3, period2: 6, period3: 12, period4: 24 }, visible: true, lineWidth: 2, colors: ['#e6a23c'] },
  hma: { kind: 'hma', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  gmma: { kind: 'gmma', parameters: {}, visible: true, lineWidth: 2,
    colors: ['#1b9e77', '#2aac8a', '#39ba9d', '#48c8b0', '#57d6c3', '#66e4d6', '#a347d8', '#b15bdc', '#bf6fe0', '#cd83e4', '#db97e8', '#e9abec'] },
  sma: { kind: 'sma', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  tma: { kind: 'tma', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#9b6dff'] },
  'atr-channel': { kind: 'atr-channel', parameters: { period: 20, atrPeriod: 14, multiplier: 2 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  keltner: { kind: 'keltner', parameters: { period: 20, atrPeriod: 10, multiplier: 2 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  donchian: { kind: 'donchian', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  'linreg-channel': { kind: 'linreg-channel', parameters: { period: 100, multiplier: 2 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  'nw-envelope': { kind: 'nw-envelope', parameters: { period: 100, bandwidth: 8, multiplier: 3 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#9b6dff'] },
  ichimoku: { kind: 'ichimoku', parameters: { conversion: 9, base: 26, span: 52, displacement: 26 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e84d64', '#109e7c', '#e6a23c', '#9b6dff', '#109e7c', '#e84d64'] },
  cci: { kind: 'cci', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  mfi: { kind: 'mfi', parameters: { period: 14 }, visible: true, lineWidth: 2, colors: ['#9b6dff'] },
  wr: { kind: 'wr', parameters: { period: 14 }, visible: true, lineWidth: 2, colors: ['#e6a23c'] },
  dmi: { kind: 'dmi', parameters: { period: 14, signal: 14 }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64', '#2962ff'] },
  'stoch-rsi': { kind: 'stoch-rsi', parameters: { period: 14, stochPeriod: 14, k: 3, d: 3 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c'] },
  skdj: { kind: 'skdj', parameters: { period: 9, smooth: 3 }, visible: true, lineWidth: 2, colors: ['#2962ff', '#e6a23c'] },
  adx: { kind: 'adx', parameters: { period: 14, signal: 14 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  ao: { kind: 'ao', parameters: { fast: 5, slow: 34 }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  roc: { kind: 'roc', parameters: { period: 12 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  'volume-ratio': { kind: 'volume-ratio', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#9b6dff'] },
  cmf: { kind: 'cmf', parameters: { period: 20 }, visible: true, lineWidth: 2, colors: ['#109e7c'] },
  sar: { kind: 'sar', parameters: { start: 0.02, step: 0.02, maximum: 0.2 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  fisher: { kind: 'fisher', parameters: { period: 9 }, visible: true, lineWidth: 2, colors: ['#2962ff', '#e6a23c'] },
  squeeze: { kind: 'squeeze', parameters: { period: 20, multiplier: 2, kcPeriod: 20, kcMultiplier: 1.5 }, visible: true, lineWidth: 2,
    colors: ['#2ecc71', '#188c52', '#ef5350', '#a32f3e', '#222222', '#aaaaaa', '#2962ff'] },
  wavetrend: { kind: 'wavetrend', parameters: { channel: 10, average: 21, signal: 4 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64', '#2962ff'] },
  'smi-ergodic': { kind: 'smi-ergodic', parameters: { fast: 5, slow: 20, signal: 5 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#8a96a6'] },
  qqe: { kind: 'qqe', parameters: { period: 14, smoothing: 5, multiplier: 4.236 }, visible: true, lineWidth: 2,
    colors: ['#e6a23c', '#e84d64'] },
  vfi: { kind: 'vfi', parameters: { period: 130, coefficient: 0.2, volumeMultiplier: 2.5, signal: 5 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e6a23c', '#8a96a6'] },
  'vix-fix': { kind: 'vix-fix', parameters: { period: 22, bandPeriod: 20, multiplier: 2, rangePeriod: 50, percentile: 0.85 },
    visible: true, lineWidth: 2, colors: ['#8a96a6', '#109e7c', '#29b6c8', '#e6a23c'] },
  'mtf-macd': { kind: 'mtf-macd', parameters: { timeframe: '1d', fast: 12, slow: 26, signal: 9 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#109e7c', '#e84d64'] },
  'mtf-supertrend': { kind: 'mtf-supertrend', parameters: { timeframe: '1d', period: 10, multiplier: 3 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  pivots: { kind: 'pivots', parameters: { period: '1d' }, visible: true, lineWidth: 2,
    colors: ['#e6a23c', '#e84d64', '#109e7c', '#b62740', '#087b5f'] },
  'ut-bot': { kind: 'ut-bot', parameters: { period: 10, multiplier: 1 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#109e7c', '#e84d64'] },
  alphatrend: { kind: 'alphatrend', parameters: { period: 14, multiplier: 1, momentum: 'mfi' }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#109e7c', '#e84d64'] },
  halftrend: { kind: 'halftrend', parameters: { amplitude: 2, atrPeriod: 100, channelDeviation: 2 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e84d64', '#109e7c', '#109e7c', '#e84d64'] },
  'pivot-supertrend': { kind: 'pivot-supertrend', parameters: { pivotPeriod: 2, atrPeriod: 10, multiplier: 3 }, visible: true, lineWidth: 2,
    colors: ['#2962ff', '#e6a23c', '#109e7c', '#e84d64'] },
  'support-resistance': { kind: 'support-resistance', parameters: { left: 3, right: 3, atrPeriod: 14, multiplier: 0.5 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  'indicator-divergence': { kind: 'indicator-divergence', parameters: { left: 3, right: 3, period: 14, minSeparation: 5, maxSeparation: 60 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  'trendline-breakout': { kind: 'trendline-breakout', parameters: { left: 3, right: 3 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64', '#109e7c', '#e84d64'] },
  dow: { kind: 'dow', parameters: { left: 3, right: 3 }, visible: true, lineWidth: 2,
    colors: ['#e84d64', '#109e7c', '#109e7c', '#e84d64', '#8a96a6'] },
  'sweep-reversal': { kind: 'sweep-reversal', parameters: { left: 3, right: 3 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  patterns: { kind: 'patterns', parameters: { left: 3, right: 3, tolerance: 1, lookback: 100, dojiRatio: 0.1, shadowRatio: 2 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64', '#8a96a6'] },
  'opening-range': { kind: 'opening-range', parameters: { minutes: 60 }, visible: true, lineWidth: 2,
    colors: ['#e84d64', '#109e7c', '#109e7c', '#e84d64'] },
  'key-levels': { kind: 'key-levels', parameters: { period: '1d' }, visible: true, lineWidth: 2,
    colors: ['#e84d64', '#109e7c', '#2962ff', '#e6a23c'] },
  'futures-net-inflow': { kind: 'futures-net-inflow', parameters: {}, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  'cvd-divergence': { kind: 'cvd-divergence', parameters: { left: 3, right: 3, minSeparation: 5, maxSeparation: 60 },
    visible: true, lineWidth: 2, colors: ['#2962ff', '#109e7c', '#e84d64', '#109e7c', '#e84d64'] },
  'multi-timeframe-structure': { kind: 'multi-timeframe-structure', parameters: { period1: '1h', period2: '4h', period3: '1d', left: 3, right: 3 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64', '#8a96a6'] },
  'swing-volume-profile': { kind: 'swing-volume-profile', parameters: { bars: 8, bins: 24, left: 3, right: 3 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64', '#e6a23c'] },
  footprint: { kind: 'footprint', parameters: { bars: 8, bins: 24 }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  'footprint-statistics': { kind: 'footprint-statistics', parameters: { bars: 8 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64', '#2962ff'] },
  'large-orders': { kind: 'large-orders', parameters: { threshold: 100000 }, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  'spot-net-inflow': { kind: 'spot-net-inflow', parameters: {}, visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
  tpo: { kind: 'tpo', parameters: { bars: 8, bins: 24, sessionMinutes: 30 }, visible: true, lineWidth: 2, colors: ['#2962ff'] },
  'orderbook-profile': { kind: 'orderbook-profile', parameters: { bins: 24, rangePercent: 5 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  'liquidity-heatmap': { kind: 'liquidity-heatmap', parameters: { bins: 24, rangePercent: 5 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  'limit-order-heatmap': { kind: 'limit-order-heatmap', parameters: { bins: 24, rangePercent: 5 }, visible: true, lineWidth: 2,
    colors: ['#109e7c', '#e84d64'] },
  'large-order-net-positions': { kind: 'large-order-net-positions', parameters: { threshold: 100000, rangePercent: 5 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64', '#2962ff'] },
  'max-pain': { kind: 'max-pain', parameters: { expiryRank: 1 }, visible: true, lineWidth: 2, colors: ['#e6a23c'] },
  'smt-divergence': { kind: 'smt-divergence', parameters: { peerSymbol: 'ETHUSDT', left: 3, right: 3, minSeparation: 5, maxSeparation: 60 },
    visible: true, lineWidth: 2, colors: ['#109e7c', '#e84d64'] },
}

/** 按参考页顺序排列的完整特色和经典目录。 */
export const indicatorDefinitions: readonly IndicatorDefinition[] = [
  ...Object.entries(catalogText).map(([id, copy]): IndicatorDefinition => {
    const kind = featured[id] ?? null
    return { id, name: copy.name, aliases: kind === null ? [] : featuredAliases[kind] ?? [], category: 'featured', kind,
      availability: kind !== null ? 'available' : requiresData.has(id) ? 'data' : 'rules', reason: kind === null ? copy.reason : null,
      description: kind === null ? null : featuredDescriptionText[kind] ?? null,
      placement: kind === null ? null : indicatorMetadata[kind].placement, algorithmVersion: kind === null ? null : 1 }
  }),
  ...classic.map((id): IndicatorDefinition => {
    if (id in classicDeferredText) {
      const copy = classicDeferredText[id as keyof typeof classicDeferredText]
      return { id, name: copy.name, aliases: [], category: 'classic', kind: null, availability: 'rules', reason: copy.reason,
        description: null, placement: null, algorithmVersion: null }
    }
    const kind = id as IndicatorKind
    return { id, name: indicatorText.names[kind], aliases: [], category: 'classic', kind, availability: 'available', reason: null,
      description: classicDescriptionText[kind] ?? null, placement: indicatorMetadata[kind].placement, algorithmVersion: 1 }
  }),
]
/**
 * 返回可用指标的中文名称。
 * @param kind - 已实现指标种类。
 * @returns 目录显示名称。
 */
export function indicatorName(kind: IndicatorKind): string { return indicatorText.names[kind] }
/**
 * 创建参数和样式均不共享的默认实例。
 * @param kind - 已实现指标种类。
 * @returns 独立的默认配置。
 */
export function createIndicatorInstance(kind: IndicatorKind): IndicatorInstance { return structuredClone(defaults[kind]) }
