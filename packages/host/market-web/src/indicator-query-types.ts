/** 模型指标查询的有界数值与事件字段；不依赖图表或浏览器。 */
import type { CandleInterval, MarketAmount, MarketCandle, MarketSource } from '@deepseek-ai/dsh-host-market-binance'
import type {
  IndicatorDirection, IndicatorHeatCell, IndicatorHeatmap, IndicatorKind, IndicatorMarker, IndicatorPoint,
  IndicatorProfile, IndicatorProfileLevel, IndicatorRegion, IndicatorResult, IndicatorSegment, IndicatorSeries,
  IndicatorStructurePoint, IndicatorStructureRow, IndicatorSummary, IndicatorZone,
} from './indicators/types.ts'

/** total 为确认筛选后的真实条数；只有资源裁剪才将 truncated 设为 true。 */
export interface IndicatorQueryCollection<Item> {
  readonly items: Item[]
  readonly total: number
  readonly truncated: boolean
}

/** 确认属于形成时刻；基础柱收盘使用 market.updatedAt，无对应柱或缺来源观察证据时为 null。 */
export interface IndicatorQueryConfirmation {
  readonly confirmed: boolean
  readonly candleClosed: boolean | null
}

/** 数值与事件保留原始语义字段，删除图表颜色索引。 */
export type IndicatorQueryTimed<Item> = Omit<Item, 'colorIndex'> & IndicatorQueryConfirmation

/** 逐点分类保留引擎编码，包括 Squeeze 状态与 VixFix 高亮；未编码时为 null。 */
export interface IndicatorQueryPoint extends IndicatorQueryTimed<IndicatorPoint> {
  readonly colorIndex: number | null
}

/** 全部固定曲线都保留，各曲线独立裁剪最近数值点。 */
export interface IndicatorQuerySeries extends Pick<IndicatorSeries, 'key' | 'type'> {
  readonly points: IndicatorQueryCollection<IndicatorQueryPoint>
}

/** 多周期行保留来源状态，各行独立裁剪最近结构点。 */
export interface IndicatorQueryStructure extends Pick<IndicatorStructureRow, 'interval' | 'status'> {
  readonly points: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorStructurePoint>>
}

/** 蜡烛缺失的主动成交量字段固定为 null，不以零补齐。 */
export interface IndicatorQueryCandle extends Omit<MarketCandle, 'takerBuyVolume' | 'takerBuyQuoteVolume'> {
  readonly takerBuyVolume: MarketAmount | null
  readonly takerBuyQuoteVolume: MarketAmount | null
}

/** 叠加蜡烛使用开收盘时间精确匹配来源的 observedAt 判断收盘；缺少来源观察时刻时保留 false/null。 */
export interface IndicatorQueryOverlayCandle extends IndicatorQueryConfirmation {
  readonly candle: IndicatorQueryCandle
  readonly confirmedAt: number
}

/** 热图保留模式、原始单位和裁剪前的单元数。 */
export interface IndicatorQueryHeatmap extends Pick<IndicatorHeatmap, 'mode' | 'unit'> {
  readonly cells: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorHeatCell>>
}

/** 价格分布按 observedAt 确认；价格档没有基础柱目标，candleClosed 为 null。 */
export interface IndicatorQueryProfile extends Omit<IndicatorProfile, 'levels'>, IndicatorQueryConfirmation {
  readonly levels: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorProfileLevel>>
}

/** 查询保留所有引擎输出类别，缺省集合为空且缺省热图、分布为 null。 */
export interface IndicatorQueryData {
  readonly series: IndicatorQuerySeries[]
  readonly regions: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorRegion>>
  readonly candles: IndicatorQueryCollection<IndicatorQueryOverlayCandle>
  readonly directions: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorDirection>>
  readonly markers: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorMarker>>
  readonly segments: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorSegment>>
  readonly zones: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorZone>>
  readonly structure: IndicatorQueryStructure[]
  readonly heatmap: IndicatorQueryHeatmap | null
  readonly profile: IndicatorQueryProfile | null
  readonly summaries: IndicatorQueryCollection<IndicatorQueryTimed<IndicatorSummary>>
}

/** 原始指标标识和已解析参数伴随有界输出；truncated 汇总所有真实资源省略。 */
export interface IndicatorQueryResult extends Pick<IndicatorResult, 'algorithmVersion' | 'placement' | 'status' | 'reason' | 'unit' | 'anchorTime'> {
  readonly id: IndicatorKind
  readonly evaluatedAt: number
  readonly sources: IndicatorQuerySource[]
  readonly resolvedParameters: { name: string; value: number | string }[]
  readonly data: IndicatorQueryData
  readonly truncated: boolean
}

/** 当前指标依赖的真实来源身份和诊断；没有实际观察时间时保留 null。 */
export interface IndicatorQuerySource {
  readonly role: 'base' | 'history' | 'higher' | 'trades' | 'depth' | 'spot' | 'options' | 'reference'
  readonly product: string
  readonly symbol: string | null
  readonly interval: string | null
  readonly underlying: string | null
  readonly status: string
  readonly error: string | null
  readonly observedAt: number | null
}

/** 一次 USDⓈ-M 指标查询的实际来源状态与输入覆盖信息。 */
export interface IndicatorQueryBundle {
  readonly symbol: string
  readonly product: 'usdm'
  readonly interval: CandleInterval
  readonly observedAt: number
  readonly sourceStatus: MarketSource['status']
  readonly sourceError: string | null
  readonly historyStart: number | null
  readonly inputCandles: number
  readonly closedOnly: boolean
  readonly indicators: IndicatorQueryResult[]
}
