/** 指标计算、设置与图形适配共用的类型；不依赖浏览器运行时。 */
import type { CandleInterval, MarketAggregateTrade, MarketCandle, MarketCandles, MarketDepthHistory, MarketOptionChain, MarketSpotCandles } from '@deepseek-ai/dsh-host-market-binance'

/** 已有明确公式和输入的指标标识。 */
export type IndicatorKind = 'volume' | 'ma' | 'ema' | 'boll' | 'macd' | 'kdj' | 'rsi' | 'atr' | 'obv'
  | 'vwap' | 'supertrend' | 'fvg' | 'chandelier' | 'previous-levels' | 'higher-candles'
  | 'bbi' | 'hma' | 'gmma' | 'sma' | 'tma' | 'atr-channel' | 'keltner' | 'donchian' | 'linreg-channel' | 'nw-envelope' | 'ichimoku'
  | 'cci' | 'mfi' | 'wr' | 'dmi' | 'stoch-rsi' | 'skdj' | 'adx' | 'ao' | 'roc' | 'volume-ratio' | 'cmf' | 'sar'
  | 'fisher' | 'squeeze' | 'wavetrend' | 'smi-ergodic' | 'qqe' | 'vfi' | 'vix-fix'
  | 'mtf-macd' | 'mtf-supertrend' | 'pivots'
  | 'ut-bot' | 'alphatrend' | 'halftrend' | 'pivot-supertrend' | 'support-resistance' | 'indicator-divergence'
  | 'trendline-breakout' | 'dow' | 'sweep-reversal' | 'patterns' | 'opening-range' | 'key-levels'
  | 'futures-net-inflow' | 'cvd-divergence' | 'multi-timeframe-structure'
  | 'swing-volume-profile' | 'footprint' | 'footprint-statistics' | 'large-orders' | 'spot-net-inflow' | 'tpo'
  | 'orderbook-profile' | 'liquidity-heatmap' | 'limit-order-heatmap' | 'large-order-net-positions' | 'max-pain' | 'smt-divergence'

/** 各指标唯一的参数键；解析层按目录校验数值和组合关系。 */
export interface IndicatorParametersMap {
  readonly volume: Readonly<Record<string, never>>
  readonly ma: { readonly period1: number; readonly period2: number; readonly period3: number }
  readonly ema: { readonly period1: number; readonly period2: number }
  readonly boll: { readonly period: number; readonly multiplier: number }
  readonly macd: { readonly fast: number; readonly slow: number; readonly signal: number }
  readonly kdj: { readonly period: number; readonly k: number; readonly d: number }
  readonly rsi: { readonly period: number }
  readonly atr: { readonly period: number }
  readonly obv: Readonly<Record<string, never>>
  readonly vwap: Readonly<Record<string, never>>
  readonly supertrend: { readonly period: number; readonly multiplier: number }
  readonly fvg: Readonly<Record<string, never>>
  readonly chandelier: { readonly period: number; readonly multiplier: number }
  readonly 'previous-levels': { readonly period: '1d' | '1w' | '1M' }
  readonly 'higher-candles': { readonly period: CandleInterval }
  readonly bbi: { readonly period1: number; readonly period2: number; readonly period3: number; readonly period4: number }
  readonly hma: { readonly period: number }
  readonly gmma: Readonly<Record<string, never>>
  readonly sma: { readonly period: number }
  readonly tma: { readonly period: number }
  readonly 'atr-channel': { readonly period: number; readonly atrPeriod: number; readonly multiplier: number }
  readonly keltner: { readonly period: number; readonly atrPeriod: number; readonly multiplier: number }
  readonly donchian: { readonly period: number }
  readonly 'linreg-channel': { readonly period: number; readonly multiplier: number }
  readonly 'nw-envelope': { readonly period: number; readonly bandwidth: number; readonly multiplier: number }
  readonly ichimoku: { readonly conversion: number; readonly base: number; readonly span: number; readonly displacement: number }
  readonly cci: { readonly period: number }
  readonly mfi: { readonly period: number }
  readonly wr: { readonly period: number }
  readonly dmi: { readonly period: number; readonly signal: number }
  readonly 'stoch-rsi': { readonly period: number; readonly stochPeriod: number; readonly k: number; readonly d: number }
  readonly skdj: { readonly period: number; readonly smooth: number }
  readonly adx: { readonly period: number; readonly signal: number }
  readonly ao: { readonly fast: number; readonly slow: number }
  readonly roc: { readonly period: number }
  readonly 'volume-ratio': { readonly period: number }
  readonly cmf: { readonly period: number }
  readonly sar: { readonly start: number; readonly step: number; readonly maximum: number }
  readonly fisher: { readonly period: number }
  readonly squeeze: { readonly period: number; readonly multiplier: number; readonly kcPeriod: number; readonly kcMultiplier: number }
  readonly wavetrend: { readonly channel: number; readonly average: number; readonly signal: number }
  readonly 'smi-ergodic': { readonly fast: number; readonly slow: number; readonly signal: number }
  readonly qqe: { readonly period: number; readonly smoothing: number; readonly multiplier: number }
  readonly vfi: { readonly period: number; readonly coefficient: number; readonly volumeMultiplier: number; readonly signal: number }
  readonly 'vix-fix': { readonly period: number; readonly bandPeriod: number; readonly multiplier: number; readonly rangePeriod: number; readonly percentile: number }
  readonly 'mtf-macd': { readonly timeframe: CandleInterval; readonly fast: number; readonly slow: number; readonly signal: number }
  readonly 'mtf-supertrend': { readonly timeframe: CandleInterval; readonly period: number; readonly multiplier: number }
  readonly pivots: { readonly period: '1d' | '1w' | '1M' }
  readonly 'ut-bot': { readonly period: number; readonly multiplier: number }
  readonly alphatrend: { readonly period: number; readonly multiplier: number; readonly momentum: 'mfi' | 'rsi' }
  readonly halftrend: { readonly amplitude: number; readonly atrPeriod: number; readonly channelDeviation: number }
  readonly 'pivot-supertrend': { readonly pivotPeriod: number; readonly atrPeriod: number; readonly multiplier: number }
  readonly 'support-resistance': { readonly left: number; readonly right: number; readonly atrPeriod: number; readonly multiplier: number }
  readonly 'indicator-divergence': { readonly left: number; readonly right: number; readonly period: number; readonly minSeparation: number; readonly maxSeparation: number }
  readonly 'trendline-breakout': { readonly left: number; readonly right: number }
  readonly dow: { readonly left: number; readonly right: number }
  readonly 'sweep-reversal': { readonly left: number; readonly right: number }
  readonly patterns: {
    readonly left: number
    readonly right: number
    readonly tolerance: number
    readonly lookback: number
    readonly dojiRatio: number
    readonly shadowRatio: number
  }
  readonly 'opening-range': { readonly minutes: number }
  readonly 'key-levels': { readonly period: '1d' | '1w' | '1M' }
  readonly 'futures-net-inflow': Readonly<Record<string, never>>
  readonly 'cvd-divergence': { readonly left: number; readonly right: number; readonly minSeparation: number; readonly maxSeparation: number }
  readonly 'multi-timeframe-structure': { readonly period1: CandleInterval; readonly period2: CandleInterval; readonly period3: CandleInterval; readonly left: number; readonly right: number }
  readonly 'swing-volume-profile': { readonly bars: number; readonly bins: number; readonly left: number; readonly right: number }
  readonly footprint: { readonly bars: number; readonly bins: number }
  readonly 'footprint-statistics': { readonly bars: number }
  readonly 'large-orders': { readonly threshold: number }
  readonly 'spot-net-inflow': Readonly<Record<string, never>>
  readonly tpo: { readonly bars: number; readonly bins: number; readonly sessionMinutes: number }
  readonly 'orderbook-profile': { readonly bins: number; readonly rangePercent: number }
  readonly 'liquidity-heatmap': { readonly bins: number; readonly rangePercent: number }
  readonly 'limit-order-heatmap': { readonly bins: number; readonly rangePercent: number }
  readonly 'large-order-net-positions': { readonly threshold: number; readonly rangePercent: number }
  readonly 'max-pain': { readonly expiryRank: number }
  readonly 'smt-divergence': { readonly peerSymbol: string; readonly left: number; readonly right: number; readonly minSeparation: number; readonly maxSeparation: number }
}

/** 所有指标共用的显示偏好。 */
export interface IndicatorInstanceStyle {
  readonly visible: boolean
  readonly colors: readonly string[]
  readonly lineWidth: 1 | 2 | 3 | 4
}

/** 一个种类只保留一个实例，顺序同时决定副图顺序。 */
export type IndicatorInstance = {
  readonly [Kind in IndicatorKind]: IndicatorInstanceStyle & {
    readonly kind: Kind
    readonly parameters: IndicatorParametersMap[Kind]
  }
}[IndicatorKind]

/** 本地图表显示偏好；时区只影响标签。 */
export interface IndicatorChartStyle {
  readonly timezone: 'utc' | 'local'
  readonly background: string
  readonly gridColor: string
  readonly upColor: string
  readonly downColor: string
  readonly crosshairColor: string
  readonly axisTextColor: string
  readonly showVerticalGrid: boolean
  readonly showHorizontalGrid: boolean
}

/** 版本化浏览器偏好；收藏允许包含暂不可用的目录项目。 */
export interface IndicatorPreferences {
  readonly version: 1
  readonly indicators: readonly IndicatorInstance[]
  readonly favorites: readonly string[]
  readonly chart: IndicatorChartStyle
}

/** Host显式注入的计算和采集资源上限。 */
export interface IndicatorRuntimeConfig {
  readonly maxCandles: number
  readonly warmupCandles: number
  readonly maxRegions: number
  readonly analytics?: IndicatorAnalyticsResources
}

/** 公开逐笔数据采集与热图单元的显式资源上限。 */
export interface IndicatorAnalyticsResources {
  readonly maxTrades: number
  readonly maxTradePages: number
  readonly maxTradeWindowMs: number
  readonly maxCells: number
}

/** 辅助接口的代次和真实状态；失败不能以空数据冒充成功。 */
export interface IndicatorSupplementalSource<Data> {
  readonly status: 'loading' | 'ready' | 'error' | 'unavailable'
  readonly data: Data | null
  readonly error: string | null
  readonly generation: number
}

/** 有界成交窗口保留实际覆盖范围，不把分页截断当作完整历史。 */
export interface IndicatorTradeWindow {
  readonly product: 'usdm'
  readonly symbol: string
  readonly baseAsset: string
  readonly quoteAsset: string
  readonly trades: readonly MarketAggregateTrade[]
  readonly requestedFrom: number
  readonly requestedTo: number
  readonly coveredFrom: number
  readonly coveredTo: number
  readonly complete: boolean
  readonly limited: boolean
}

/** 身份独立的辅助数据，不能放进同一合约的高周期来源中。 */
export interface IndicatorSupplementalFrame {
  readonly trades?: IndicatorSupplementalSource<IndicatorTradeWindow>
  readonly depth?: IndicatorSupplementalSource<MarketDepthHistory>
  readonly spot?: IndicatorSupplementalSource<MarketSpotCandles>
  readonly options?: IndicatorSupplementalSource<MarketOptionChain>
  readonly reference?: IndicatorSupplementalSource<MarketCandles>
}

/** 已有可视K线之外的高周期来源。 */
export interface IndicatorSource {
  readonly interval: CandleInterval
  readonly status: 'loading' | 'ready' | 'error'
  readonly candles: readonly MarketCandle[]
  readonly error: string | null
  /** 本次来源各页最早的真实观测时间；缺省时沿用基础行情时钟。 */
  readonly observedAt?: number
  /** 来源断档或重建时递增，普通刷新与补齐历史保持不变。 */
  readonly generation?: number
}

/** 一次计算的真实输入；history只提供预热，不扩大可视时间轴。 */
export interface IndicatorFrame {
  readonly market: MarketCandles
  readonly history: readonly MarketCandle[]
  readonly historyStatus: 'loading' | 'ready' | 'error'
  readonly historyError: string | null
  readonly sources: readonly IndicatorSource[]
  readonly now: number
  /** 单调增加的计算代次；普通刷新和辅助来源发布保持不变。 */
  readonly generation: number
  readonly supplemental?: IndicatorSupplementalFrame
}

/** 带真实开盘时间的数值；确认时刻用于区分暂定结果。 */
export interface IndicatorPoint {
  readonly openTime: number
  readonly value: number
  readonly confirmedAt: number
  /** 柱的逐点颜色索引，例如成交量的涨跌色。 */
  readonly colorIndex?: number
}

/** 输出曲线的固定键，不允许计算层与界面各自起名。 */
export type IndicatorSeriesKey = 'volume' | 'ma1' | 'ma2' | 'ma3' | 'ema1' | 'ema2' | 'upper' | 'middle' | 'lower'
  | 'dif' | 'dea' | 'histogram' | 'k' | 'd' | 'j' | 'rsi' | 'atr' | 'obv' | 'vwap' | 'supertrend'
  | 'long' | 'short' | 'high' | 'low'
  | 'bbi' | 'hma' | 'sma' | 'tma' | 'gmma1' | 'gmma2' | 'gmma3' | 'gmma4' | 'gmma5' | 'gmma6'
  | 'gmma7' | 'gmma8' | 'gmma9' | 'gmma10' | 'gmma11' | 'gmma12'
  | 'tenkan' | 'kijun' | 'senkouA' | 'senkouB' | 'chikou'
  | 'cci' | 'mfi' | 'wr' | 'plusDI' | 'minusDI' | 'adx' | 'ao' | 'roc' | 'volume-ratio' | 'cmf' | 'sar'
  | 'fisher' | 'trigger' | 'momentum' | 'squeeze-state' | 'wt1' | 'wt2' | 'smi' | 'signal' | 'qqe' | 'vfi' | 'vix'
  | 'pivot' | 'r1' | 's1' | 'r2' | 's2'
  | 'ut-stop' | 'alpha' | 'alpha-delayed' | 'halftrend' | 'pivot-supertrend' | 'center' | 'previous-close'
  | 'buy-sell-delta' | 'delta' | 'cvd'
  | 'buy-volume' | 'sell-volume' | 'regression' | 'poc' | 'tpo-count' | 'max-pain' | 'bid-notional' | 'ask-notional' | 'book-imbalance'

/** 图形中的固定语义键；计算不携带中文界面文本。 */
export type IndicatorAnnotationKey = 'buy' | 'sell' | 'support' | 'resistance'
  | 'bullish-divergence' | 'bearish-divergence' | 'breakout-up' | 'breakout-down'
  | 'dow-up' | 'dow-down' | 'dow-neutral' | 'bullish-engulfing' | 'bearish-engulfing'
  | 'doji' | 'hammer' | 'shooting-star' | 'double-top' | 'double-bottom'
  | 'opening-up' | 'opening-down' | 'sweep-up' | 'sweep-down' | 'trend-support' | 'trend-resistance'

/** 事件位于真实基础柱；确认时间属于形成或右侧确认柱。 */
export interface IndicatorMarker {
  readonly id: string
  readonly openTime: number
  readonly value: number
  readonly confirmedAt: number
  readonly labelKey: IndicatorAnnotationKey
  readonly direction: 'up' | 'down' | 'neutral'
  readonly colorIndex: number
}

/** 每段独立绘制，不连接不同事件；端点价格沿用真实报价。 */
export interface IndicatorSegment {
  readonly id: string
  readonly from: number
  readonly to: number
  readonly fromValue: number
  readonly toValue: number
  readonly confirmedAt: number
  readonly labelKey: IndicatorAnnotationKey
  readonly direction: 'up' | 'down' | 'neutral'
  readonly colorIndex: number
}

/** 已确认摆动产生的固定价格带，强度更新有独立的可知时刻。 */
export interface IndicatorZone {
  readonly id: string
  readonly from: number
  readonly to: number
  readonly lower: number
  readonly upper: number
  readonly kind: 'support' | 'resistance'
  readonly confirmedAt: number
  readonly strength: number
  readonly updatedAt: number
  readonly status: 'active' | 'invalidated'
  readonly colorIndex: number
}

/** 多周期面板中一根基础柱对应的已确认结构状态。 */
export interface IndicatorStructurePoint {
  readonly openTime: number
  readonly trend: 'up' | 'down' | 'neutral'
  readonly confirmedAt: number
}

/** 每个真实来源周期保留自身状态与可投影的结构历史。 */
export interface IndicatorStructureRow {
  readonly interval: CandleInterval
  readonly status: 'loading' | 'ready' | 'warming' | 'error'
  readonly points: readonly IndicatorStructurePoint[]
}

/** 一条折线或柱；key供本地文案与图例定位。 */
export interface IndicatorSeries {
  readonly key: IndicatorSeriesKey
  readonly type: 'line' | 'histogram' | 'points'
  readonly colorIndex: number
  /** 有正负区分的柱在负值时使用此颜色索引。 */
  readonly negativeColorIndex?: number
  readonly points: readonly IndicatorPoint[]
}

/** 带确认时刻的方向，不能仅从两条止损线反推。 */
export interface IndicatorDirection {
  readonly openTime: number
  readonly value: 'up' | 'down'
  readonly confirmedAt: number
}

/** 已确认形成的价格区间；结束可随回填或当前窗口延伸。 */
export interface IndicatorRegion {
  readonly from: number
  readonly to: number
  readonly lower: number
  readonly upper: number
  readonly direction: 'up' | 'down'
  readonly confirmedAt: number
  readonly status: 'open' | 'touched' | 'filled'
}

/** 高周期蜡烛按真实源时间绘制，并保存可知时刻。 */
export interface IndicatorOverlayCandle {
  readonly candle: MarketCandle
  readonly confirmedAt: number
}

/** 计算或来源不可用的可本地化原因。 */
export type IndicatorReason = 'not-enough-data' | 'anchor-incomplete' | 'unsupported-product' | 'unsupported-interval'
  | 'source-pending' | 'source-error' | 'requires-higher-interval' | 'taker-data-missing'
  | 'trade-coverage-incomplete' | 'resource-limit' | 'unsupported-underlying' | 'option-oi-incomplete' | 'reference-misaligned' | 'reference-same-symbol' | 'sampling-history-short'
  | 'swing-anchor-incomplete'

/** 真实时间与价格分桶；颜色只表达已有样本，不代表预测清算价。 */
export interface IndicatorHeatCell {
  readonly from: number
  readonly to: number
  readonly lower: number
  readonly upper: number
  readonly buy: number
  readonly sell: number
  readonly value: number
  readonly colorIndex: number
  readonly confirmedAt: number
}

/** 足迹或盘口采样热图的有界输出。 */
export interface IndicatorHeatmap {
  readonly mode: 'footprint' | 'liquidity' | 'depth'
  readonly unit: string | null
  readonly cells: readonly IndicatorHeatCell[]
}

/** 水平价格分布的一档；买卖量保留各自真实单位。 */
export interface IndicatorProfileLevel {
  readonly lower: number
  readonly upper: number
  readonly value: number
  readonly buy: number
  readonly sell: number
  readonly colorIndex: number
}

/** 仅在可知时刻之后展示的成交、TPO、盘口或期权价格分布。 */
export interface IndicatorProfile {
  readonly kind: 'volume' | 'tpo' | 'book' | 'options'
  readonly from: number
  readonly to: number
  readonly observedAt: number
  readonly unit: string | null
  readonly levels: readonly IndicatorProfileLevel[]
}

/** 少量最新摘要，避免将所有价格单元塞进数值面板。 */
export interface IndicatorSummary {
  readonly key: IndicatorSeriesKey
  readonly value: number
  readonly unit: string | null
  readonly observedAt: number
}

/** 一项指标的数值与图形输出；缺失数据留白，不填零。 */
export interface IndicatorResult {
  readonly algorithmVersion: 1
  readonly kind: IndicatorKind
  readonly placement: 'overlay' | 'pane'
  readonly status: 'ready' | 'warming' | 'unavailable' | 'loading' | 'error'
  readonly reason: IndicatorReason | null
  readonly series: readonly IndicatorSeries[]
  readonly regions: readonly IndicatorRegion[]
  readonly candles: readonly IndicatorOverlayCandle[]
  readonly directions: readonly IndicatorDirection[]
  readonly unit: string | null
  readonly anchorTime: number | null
  readonly markers?: readonly IndicatorMarker[]
  readonly segments?: readonly IndicatorSegment[]
  readonly zones?: readonly IndicatorZone[]
  readonly structure?: readonly IndicatorStructureRow[]
  readonly heatmap?: IndicatorHeatmap
  readonly profile?: IndicatorProfile
  readonly summaries?: readonly IndicatorSummary[]
}
