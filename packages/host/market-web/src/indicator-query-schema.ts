/** 指标查询工具的封闭输出 schema。 */
import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'

const TEXT = { type: 'string', required: true } as const
const NUMBER = { type: 'number', required: true } as const
const INTEGER = { type: 'integer', required: true } as const
const BOOLEAN = { type: 'boolean', required: true } as const
const NULLABLE_TEXT = { oneOf: [{ type: 'string' }, { type: 'null' }], required: true } as const
const NULLABLE_NUMBER = { oneOf: [{ type: 'number' }, { type: 'null' }], required: true } as const
const NULLABLE_BOOLEAN = { oneOf: [{ type: 'boolean' }, { type: 'null' }], required: true } as const
const INTERVAL = { ...TEXT, enum: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'] } as const
const DIRECTION = { ...TEXT, enum: ['up', 'down'] } as const
const TREND = { ...TEXT, enum: ['up', 'down', 'neutral'] } as const
const CONFIRMATION = { confirmed: BOOLEAN, candleClosed: NULLABLE_BOOLEAN } as const

/** 保留各字段字面量类型，所有嵌套对象都拒绝未声明字段。 */
function objectSchema<const P extends ParameterSchemaSpec>(properties: P) {
  return { type: 'object', additionalProperties: false, properties } as const
}

/** 显式固定对象或集合字段，避免缺省内容被省略。 */
function required<const S extends ValueSchemaSpec>(schema: S) {
  return { ...schema, required: true } as const
}

/** 数组元素始终由具体 schema 约束。 */
function arraySchema<const S extends ValueSchemaSpec>(items: S) {
  return { type: 'array', items, required: true } as const
}

/** 缺少可用内容时只接受显式 null。 */
function nullable<const S extends ValueSchemaSpec>(schema: S) {
  return { oneOf: [schema, { type: 'null' }], required: true } as const
}

/** total 统计确认筛选后的条数，truncated 仅表达资源裁剪。 */
function collection<const S extends ValueSchemaSpec>(items: S) {
  return objectSchema({ items: arraySchema(items), total: INTEGER, truncated: BOOLEAN })
}

const SERIES_KEY = { ...TEXT, enum: [
  'volume', 'ma1', 'ma2', 'ma3', 'ema1', 'ema2', 'upper', 'middle', 'lower',
  'dif', 'dea', 'histogram', 'k', 'd', 'j', 'rsi', 'atr', 'obv', 'vwap', 'supertrend',
  'long', 'short', 'high', 'low', 'bbi', 'hma', 'sma', 'tma',
  'gmma1', 'gmma2', 'gmma3', 'gmma4', 'gmma5', 'gmma6', 'gmma7', 'gmma8', 'gmma9', 'gmma10', 'gmma11', 'gmma12',
  'tenkan', 'kijun', 'senkouA', 'senkouB', 'chikou',
  'cci', 'mfi', 'wr', 'plusDI', 'minusDI', 'adx', 'ao', 'roc', 'volume-ratio', 'cmf', 'sar',
  'fisher', 'trigger', 'momentum', 'squeeze-state', 'wt1', 'wt2', 'smi', 'signal', 'qqe', 'vfi', 'vix',
  'pivot', 'r1', 's1', 'r2', 's2', 'ut-stop', 'alpha', 'alpha-delayed', 'halftrend', 'pivot-supertrend', 'center', 'previous-close',
  'buy-sell-delta', 'delta', 'cvd', 'buy-volume', 'sell-volume', 'regression', 'poc', 'tpo-count', 'max-pain',
  'bid-notional', 'ask-notional', 'book-imbalance',
] } as const
const ANNOTATION_KEY = { ...TEXT, enum: [
  'buy', 'sell', 'support', 'resistance', 'bullish-divergence', 'bearish-divergence', 'breakout-up', 'breakout-down',
  'dow-up', 'dow-down', 'dow-neutral', 'bullish-engulfing', 'bearish-engulfing', 'doji', 'hammer', 'shooting-star',
  'double-top', 'double-bottom', 'opening-up', 'opening-down', 'sweep-up', 'sweep-down', 'trend-support', 'trend-resistance',
] } as const
const INDICATOR_KIND = { ...TEXT, enum: [
  'volume', 'ma', 'ema', 'boll', 'macd', 'kdj', 'rsi', 'atr', 'obv',
  'vwap', 'supertrend', 'fvg', 'chandelier', 'previous-levels', 'higher-candles',
  'bbi', 'hma', 'gmma', 'sma', 'tma', 'atr-channel', 'keltner', 'donchian', 'linreg-channel', 'nw-envelope', 'ichimoku',
  'cci', 'mfi', 'wr', 'dmi', 'stoch-rsi', 'skdj', 'adx', 'ao', 'roc', 'volume-ratio', 'cmf', 'sar',
  'fisher', 'squeeze', 'wavetrend', 'smi-ergodic', 'qqe', 'vfi', 'vix-fix', 'mtf-macd', 'mtf-supertrend', 'pivots',
  'ut-bot', 'alphatrend', 'halftrend', 'pivot-supertrend', 'support-resistance', 'indicator-divergence',
  'trendline-breakout', 'dow', 'sweep-reversal', 'patterns', 'opening-range', 'key-levels',
  'futures-net-inflow', 'cvd-divergence', 'multi-timeframe-structure',
  'swing-volume-profile', 'footprint', 'footprint-statistics', 'large-orders', 'spot-net-inflow', 'tpo',
  'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions', 'max-pain', 'smt-divergence',
] } as const
const REASON = nullable({ type: 'string', enum: [
  'not-enough-data', 'anchor-incomplete', 'unsupported-product', 'unsupported-interval',
  'source-pending', 'source-error', 'requires-higher-interval', 'taker-data-missing',
  'trade-coverage-incomplete', 'resource-limit', 'unsupported-underlying', 'option-oi-incomplete', 'reference-misaligned',
  'reference-same-symbol', 'sampling-history-short', 'swing-anchor-incomplete',
] })

const POINT = objectSchema({
  openTime: NUMBER, value: NUMBER, confirmedAt: NUMBER,
  colorIndex: {
    ...NULLABLE_NUMBER,
    description: '原始逐点分类：squeeze-state 的 4 表示挤压、5 表示释放、6 表示中性；squeeze momentum 的 0 表示正值增强、1 表示正值减弱、2 表示负值增强、3 表示负值减弱；vix 的 1 表示高亮、0 表示普通；其余沿用引擎索引，未提供时为 null。',
  },
  ...CONFIRMATION,
})
const SERIES = objectSchema({
  key: SERIES_KEY, type: { ...TEXT, enum: ['line', 'histogram', 'points'] }, points: required(collection(POINT)),
})
const REGION = objectSchema({
  from: NUMBER, to: NUMBER, lower: NUMBER, upper: NUMBER, direction: DIRECTION,
  confirmedAt: NUMBER, status: { ...TEXT, enum: ['open', 'touched', 'filled'] }, ...CONFIRMATION,
})
const AMOUNT = objectSchema({ value: NUMBER, unit: TEXT, kind: { ...TEXT, enum: ['base-asset', 'quote-asset', 'contracts'] } })
const CANDLE = objectSchema({
  openTime: NUMBER, closeTime: NUMBER, open: NUMBER, high: NUMBER, low: NUMBER, close: NUMBER,
  volume: required(AMOUNT), quoteVolume: nullable(AMOUNT), baseVolume: nullable(AMOUNT),
  takerBuyVolume: nullable(AMOUNT), takerBuyQuoteVolume: nullable(AMOUNT),
})
const OVERLAY_CANDLE = objectSchema({ candle: required(CANDLE), confirmedAt: NUMBER, ...CONFIRMATION })
const DIRECTION_POINT = objectSchema({ openTime: NUMBER, value: DIRECTION, confirmedAt: NUMBER, ...CONFIRMATION })
const MARKER = objectSchema({
  id: TEXT, openTime: NUMBER, value: NUMBER, confirmedAt: NUMBER, labelKey: ANNOTATION_KEY, direction: TREND, ...CONFIRMATION,
})
const SEGMENT = objectSchema({
  id: TEXT, from: NUMBER, to: NUMBER, fromValue: NUMBER, toValue: NUMBER,
  confirmedAt: NUMBER, labelKey: ANNOTATION_KEY, direction: TREND, ...CONFIRMATION,
})
const ZONE = objectSchema({
  id: TEXT, from: NUMBER, to: NUMBER, lower: NUMBER, upper: NUMBER, kind: { ...TEXT, enum: ['support', 'resistance'] },
  confirmedAt: NUMBER, strength: NUMBER, updatedAt: NUMBER, status: { ...TEXT, enum: ['active', 'invalidated'] }, ...CONFIRMATION,
})
const STRUCTURE_POINT = objectSchema({ openTime: NUMBER, trend: TREND, confirmedAt: NUMBER, ...CONFIRMATION })
const STRUCTURE = objectSchema({
  interval: INTERVAL, status: { ...TEXT, enum: ['loading', 'ready', 'warming', 'error'] }, points: required(collection(STRUCTURE_POINT)),
})
const HEAT_CELL = objectSchema({
  from: NUMBER, to: NUMBER, lower: NUMBER, upper: NUMBER, buy: NUMBER, sell: NUMBER,
  value: NUMBER, confirmedAt: NUMBER, ...CONFIRMATION,
})
const HEATMAP = objectSchema({
  mode: { ...TEXT, enum: ['footprint', 'liquidity', 'depth'] }, unit: NULLABLE_TEXT, cells: required(collection(HEAT_CELL)),
})
const PROFILE_LEVEL = objectSchema({ lower: NUMBER, upper: NUMBER, value: NUMBER, buy: NUMBER, sell: NUMBER, ...CONFIRMATION })
const PROFILE = objectSchema({
  kind: { ...TEXT, enum: ['volume', 'tpo', 'book', 'options'] }, from: NUMBER, to: NUMBER, observedAt: NUMBER,
  unit: NULLABLE_TEXT, levels: required(collection(PROFILE_LEVEL)), ...CONFIRMATION,
})
const SUMMARY = objectSchema({ key: SERIES_KEY, value: NUMBER, unit: NULLABLE_TEXT, observedAt: NUMBER, ...CONFIRMATION })
const DATA = objectSchema({
  series: arraySchema(SERIES), regions: required(collection(REGION)), candles: required(collection(OVERLAY_CANDLE)),
  directions: required(collection(DIRECTION_POINT)), markers: required(collection(MARKER)), segments: required(collection(SEGMENT)),
  zones: required(collection(ZONE)), structure: arraySchema(STRUCTURE), heatmap: nullable(HEATMAP), profile: nullable(PROFILE),
  summaries: required(collection(SUMMARY)),
})
const SOURCE = objectSchema({
  role: { ...TEXT, enum: ['base', 'history', 'higher', 'trades', 'depth', 'spot', 'options', 'reference'] },
  product: TEXT, symbol: NULLABLE_TEXT, interval: NULLABLE_TEXT, underlying: NULLABLE_TEXT,
  status: TEXT, error: NULLABLE_TEXT, observedAt: NULLABLE_NUMBER,
})

/** 单项指标保留已解析参数、完整有界输出和实际计算状态。 */
export const INDICATOR_QUERY_RESULT_SCHEMA = objectSchema({
  id: INDICATOR_KIND, algorithmVersion: { ...INTEGER, const: 1 }, placement: { ...TEXT, enum: ['overlay', 'pane'] },
  status: { ...TEXT, enum: ['ready', 'warming', 'unavailable', 'loading', 'error'] }, reason: REASON,
  unit: NULLABLE_TEXT, anchorTime: NULLABLE_NUMBER, evaluatedAt: NUMBER, sources: arraySchema(SOURCE),
  resolvedParameters: arraySchema(objectSchema({
    name: TEXT, value: { oneOf: [{ type: 'number' }, { type: 'string' }], required: true },
  })),
  data: required(DATA), truncated: BOOLEAN,
}) satisfies ValueSchemaSpec

/** 一次指标查询的来源元数据和完整有界结果。 */
export const INDICATOR_QUERY_SCHEMA = objectSchema({
  symbol: TEXT, product: { ...TEXT, const: 'usdm' }, interval: INTERVAL, observedAt: NUMBER,
  sourceStatus: { ...TEXT, enum: ['disabled', 'loading', 'ready', 'stale', 'error'] }, sourceError: NULLABLE_TEXT,
  historyStart: NULLABLE_NUMBER, inputCandles: INTEGER, closedOnly: BOOLEAN, indicators: arraySchema(INDICATOR_QUERY_RESULT_SCHEMA),
}) satisfies ValueSchemaSpec
