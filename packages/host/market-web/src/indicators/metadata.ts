/** 公式输出、单位与预热种子的统一声明；不依赖目录文案和图表运行时。 */
import type { IndicatorKind, IndicatorSeries, IndicatorSeriesKey } from './types.ts'

/** 一条输出的固定名称、图形和调色板位置。 */
export type IndicatorSeriesDefinition = Omit<IndicatorSeries, 'points'>

/** 引擎与目录共享的计算声明。 */
export interface IndicatorCalculationMetadata {
  readonly placement: 'overlay' | 'pane'
  readonly unit: 'quote' | 'volume' | 'none'
  readonly recursive: boolean
  readonly series: readonly IndicatorSeriesDefinition[]
}

function line(key: IndicatorSeriesKey, colorIndex = 0): IndicatorSeriesDefinition {
  return { key, type: 'line', colorIndex }
}

function overlay(series: readonly IndicatorSeriesDefinition[], recursive = false): IndicatorCalculationMetadata {
  return { placement: 'overlay', unit: 'quote', recursive, series }
}

function pane(
  series: readonly IndicatorSeriesDefinition[], unit: IndicatorCalculationMetadata['unit'] = 'none', recursive = false,
): IndicatorCalculationMetadata {
  return { placement: 'pane', unit, recursive, series }
}

const bands = [line('upper'), line('middle', 1), line('lower', 2)]
const macd = [line('dif'), line('dea', 1), { key: 'histogram', type: 'histogram', colorIndex: 2, negativeColorIndex: 3 }] as const

/** 每个可计算指标只有一份输出与单位声明，序列顺序同时决定图例顺序。 */
export const indicatorMetadata: Readonly<Record<IndicatorKind, IndicatorCalculationMetadata>> = {
  volume: pane([{ key: 'volume', type: 'histogram', colorIndex: 0 }], 'volume'),
  ma: overlay([line('ma1'), line('ma2', 1), line('ma3', 2)]),
  ema: overlay([line('ema1'), line('ema2', 1)], true),
  boll: overlay(bands),
  macd: pane(macd, 'quote', true),
  kdj: pane([line('k'), line('d', 1), line('j', 2)], 'none', true),
  rsi: pane([line('rsi')], 'none', true),
  atr: pane([line('atr')], 'quote', true),
  obv: pane([line('obv')], 'volume', true),
  vwap: overlay([line('vwap')], true),
  supertrend: overlay([line('supertrend')], true),
  chandelier: overlay([line('long'), line('short', 1)], true),
  fvg: { placement: 'overlay', unit: 'none', recursive: true, series: [] },
  'previous-levels': overlay([line('high'), line('low', 1)]),
  'higher-candles': overlay([]),
  bbi: overlay([line('bbi')]), hma: overlay([line('hma')]),
  gmma: overlay([line('gmma1'), line('gmma2', 1), line('gmma3', 2), line('gmma4', 3), line('gmma5', 4), line('gmma6', 5),
    line('gmma7', 6), line('gmma8', 7), line('gmma9', 8), line('gmma10', 9), line('gmma11', 10), line('gmma12', 11)], true),
  sma: overlay([line('sma')]), tma: overlay([line('tma')]),
  'atr-channel': overlay(bands, true), keltner: overlay(bands, true), donchian: overlay(bands),
  'linreg-channel': overlay(bands), 'nw-envelope': overlay(bands),
  ichimoku: overlay([line('tenkan'), line('kijun', 1), line('senkouA', 2), line('senkouB', 3), line('chikou', 4)]),
  cci: pane([line('cci')]), mfi: pane([line('mfi')]), wr: pane([line('wr')]),
  dmi: pane([line('plusDI'), line('minusDI', 1), line('adx', 2)], 'none', true),
  'stoch-rsi': pane([line('k'), line('d', 1)], 'none', true),
  skdj: pane([line('k'), line('d', 1)], 'none', true), adx: pane([line('adx')], 'none', true),
  ao: pane([{ key: 'ao', type: 'histogram', colorIndex: 0, negativeColorIndex: 1 }], 'quote'),
  roc: pane([line('roc')]), 'volume-ratio': pane([line('volume-ratio')]), cmf: pane([line('cmf')]),
  sar: overlay([{ key: 'sar', type: 'points', colorIndex: 0 }], true),
  fisher: pane([line('fisher'), line('trigger', 1)], 'none', true),
  squeeze: pane([{ key: 'momentum', type: 'histogram', colorIndex: 0 },
    { key: 'squeeze-state', type: 'points', colorIndex: 4 }], 'quote'),
  wavetrend: pane([line('wt1'), line('wt2', 1), { key: 'histogram', type: 'histogram', colorIndex: 2 }], 'none', true),
  'smi-ergodic': pane([line('smi'), line('signal', 1), { key: 'histogram', type: 'histogram', colorIndex: 2 }], 'none', true),
  qqe: pane([line('rsi'), line('qqe', 1)], 'none', true),
  vfi: pane([line('vfi'), line('signal', 1), { key: 'histogram', type: 'histogram', colorIndex: 2 }], 'none', true),
  'vix-fix': pane([{ key: 'vix', type: 'histogram', colorIndex: 0 }, line('upper', 2), line('high', 3)]),
  'mtf-macd': pane(macd, 'quote', true), 'mtf-supertrend': overlay([line('supertrend')], true),
  pivots: overlay([line('pivot'), line('r1', 1), line('s1', 2), line('r2', 3), line('s2', 4)]),
  'ut-bot': overlay([line('ut-stop')], true),
  alphatrend: overlay([line('alpha'), line('alpha-delayed', 1)], true),
  halftrend: overlay([line('halftrend'), line('upper', 1), line('lower', 2)], true),
  'pivot-supertrend': overlay([line('pivot-supertrend'), line('center', 1)], true),
  'support-resistance': overlay([], true), 'indicator-divergence': overlay([], true),
  'trendline-breakout': overlay([], true), dow: overlay([line('high'), line('low', 1)], true),
  'sweep-reversal': overlay([], true), patterns: overlay([]), 'opening-range': overlay([line('upper'), line('lower', 1)]),
  'key-levels': overlay([line('high'), line('low', 1), line('previous-close', 2), line('pivot', 3)]),
  'multi-timeframe-structure': { placement: 'overlay', unit: 'none', recursive: true, series: [] },
  'futures-net-inflow': pane([{ key: 'buy-sell-delta', type: 'histogram', colorIndex: 0, negativeColorIndex: 1 }], 'quote'),
  'cvd-divergence': pane([line('cvd'), { key: 'delta', type: 'histogram', colorIndex: 1, negativeColorIndex: 2 }], 'volume'),
  'swing-volume-profile': overlay([line('regression'), line('poc', 2)]), footprint: overlay([]),
  'footprint-statistics': pane([{ key: 'buy-volume', type: 'histogram', colorIndex: 0 },
    { key: 'sell-volume', type: 'histogram', colorIndex: 1 },
    { key: 'delta', type: 'histogram', colorIndex: 2, negativeColorIndex: 1 }], 'volume'),
  'large-orders': overlay([]),
  'spot-net-inflow': pane([{ key: 'buy-sell-delta', type: 'histogram', colorIndex: 0, negativeColorIndex: 1 }], 'quote'),
  tpo: overlay([]), 'orderbook-profile': overlay([]), 'liquidity-heatmap': overlay([]), 'limit-order-heatmap': overlay([]),
  'large-order-net-positions': pane([line('bid-notional'), line('ask-notional', 1),
    { key: 'book-imbalance', type: 'histogram', colorIndex: 2 }], 'quote'),
  'max-pain': overlay([line('max-pain')]), 'smt-divergence': overlay([]),
}
