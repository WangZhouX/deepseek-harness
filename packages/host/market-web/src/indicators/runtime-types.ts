/** 每根计算的有界状态快照；与界面、图表和网络采集无关。 */
import type { IndicatorMarker, IndicatorRegion, IndicatorSegment, IndicatorSeriesKey, IndicatorZone } from './types.ts'
import type { MarketCandle } from '@deepseek-ai/dsh-host-market-binance'

/** 公式内部的周期窗口和递推值；每步返回新快照，不修改前状态。 */
export interface FormulaState {
  readonly windows: Readonly<Partial<Record<string, readonly number[]>>>
  readonly values: Readonly<Partial<Record<string, number>>>
  readonly counts: Readonly<Partial<Record<string, number>>>
  readonly regions?: readonly IndicatorRegion[]
  readonly zones?: readonly IndicatorZone[]
}

/** 一个真实开盘时间上已经完成预热的数值。 */
export interface FormulaValue {
  readonly key: IndicatorSeriesKey
  readonly value: number
  readonly colorIndex?: number
}

/** 每根公式结果，方向与数值共用该柱的可知时刻。 */
export interface FormulaSample {
  readonly state: FormulaState
  readonly values: readonly FormulaValue[]
  readonly direction?: 'up' | 'down'
  /** 本形成柱新增或按稳定id修订的事件，不能携带无限历史。 */
  readonly markers?: readonly IndicatorMarker[]
  readonly segments?: readonly IndicatorSegment[]
  /** 没有信号的结构指标也可明确完成预热。 */
  readonly ready?: boolean
}

/** 位移前的真实形成柱与数值，不复制整份递推状态。 */
export interface RawFormulaSample {
  readonly candle: MarketCandle
  readonly values: readonly FormulaValue[]
}

