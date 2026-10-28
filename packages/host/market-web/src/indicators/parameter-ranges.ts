/** 数值参数的存储约束与表单范围共用一份定义。 */

/** 表单步长不限制已保存的小数精度；整数参数必须为整值。 */
export interface IndicatorParameterRange {
  readonly min: number
  readonly max: number
  readonly step: number
  readonly integer: boolean
}

const integerRange = { min: 1, max: 200, step: 1, integer: true } as const
const multiplierRange = { min: 0.1, max: 20, step: 0.001, integer: false } as const
const special: Readonly<Partial<Record<string, IndicatorParameterRange>>> = {
  multiplier: multiplierRange, kcMultiplier: multiplierRange, volumeMultiplier: multiplierRange,
  start: { min: 0.001, max: 1, step: 0.001, integer: false },
  step: { min: 0.001, max: 1, step: 0.001, integer: false },
  maximum: { min: 0.001, max: 1, step: 0.001, integer: false },
  coefficient: { min: 0, max: 5, step: 0.001, integer: false },
  percentile: { min: 0.01, max: 1, step: 0.001, integer: false },
  bandwidth: { min: 0.1, max: 200, step: 0.1, integer: false },
  left: integerRange, right: integerRange,
  pivotPeriod: { min: 1, max: 20, step: 1, integer: true }, channelDeviation: multiplierRange,
  tolerance: { min: 0.1, max: 10, step: 0.1, integer: false },
  dojiRatio: { min: 0.01, max: 0.5, step: 0.01, integer: false },
  shadowRatio: { min: 1, max: 10, step: 0.1, integer: false },
  lookback: { min: 10, max: 200, step: 1, integer: true }, minutes: { min: 15, max: 240, step: 15, integer: true },
  bars: integerRange, bins: { min: 4, max: 100, step: 1, integer: true },
  sessionMinutes: { min: 1, max: 240, step: 1, integer: true }, rangePercent: { min: 0.1, max: 50, step: 0.1, integer: false },
  threshold: { min: 100, max: 1_000_000_000, step: 0.01, integer: false }, expiryRank: { min: 1, max: 5, step: 1, integer: true },
}

/**
 * 返回数值参数范围；未列出的小数参数键均为1至200的整值周期。
 * @param key - 已实现指标的数值参数键。
 * @returns 解析与表单共用的只读范围。
 */
export function indicatorParameterRange(key: string): IndicatorParameterRange { return special[key] ?? integerRange }
