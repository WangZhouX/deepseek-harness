/** 公开分析数据的JSON数值验证，诊断类别由所属数据解析器提供。 */

/**
 * 验证外部JSON对象，拒绝null及数组。
 * @param value - 外部字段。
 * @param field - 诊断字段名。
 * @param invalid - 所属数据的失败诊断。
 * @returns 可继续读取的字段对象。
 */
export function analyticsRecord(value: unknown, field: string, invalid: (field: string) => never): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(field)
  return value as Record<string, unknown>
}

/**
 * 验证有限正十进制数；不接受空白、十六进制或零值。
 * @param value - 外部数值字段。
 * @param field - 诊断字段名。
 * @param invalid - 所属数据的失败诊断。
 * @returns 有限正数。
 */
export function analyticsPositive(value: unknown, field: string, invalid: (field: string) => never): number {
  if (typeof value !== 'number' && typeof value !== 'string') invalid(field)
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) invalid(field)
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) invalid(field)
  return parsed
}

/**
 * 验证JSON中的非负安全整数，不从字符串隐式转换编号或时间。
 * @param value - 外部编号或毫秒时间。
 * @param field - 诊断字段名。
 * @param invalid - 所属数据的失败诊断。
 * @returns 可无损比较的非负安全整数。
 */
export function analyticsInteger(value: unknown, field: string, invalid: (field: string) => never): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid(field)
  return value
}
