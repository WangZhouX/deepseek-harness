/** 模拟交易的显示格式、HTML转义和保留单位的CSV导出。 */
import { paperUiText } from './locales/paper-ui.ts'

/**
 * 转义插入HTML文本和带引号属性的用户数据。
 * @param value - 未转义的文字。
 * @returns 可安全插入内部HTML模板的文字。
 */
export function escapePaperHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

/**
 * 以中文分组和固定小数位显示数值，缺失值使用占位符。
 * @param value - 实际数值，null表示尚无数据。
 * @param digits - 小数位数，默认两位。
 * @returns 分组后的数值或缺失占位符。
 */
export function paperNumber(value: number | null, digits = 2): string {
  return value === null ? paperUiText.placeholder : value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/**
 * 显示金额及其原始资产单位，保留两至八位小数。
 * @param value - 金额，null表示尚无数据。
 * @param asset - 结算资产标识。
 * @returns 带单位金额或缺失占位符。
 */
export function paperMoney(value: number | null, asset: string): string {
  return value === null ? paperUiText.placeholder : `${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 8 })} ${asset}`
}

/**
 * 使用浏览器本地时区显示完整年月日和时分秒。
 * @param time - Unix毫秒时间戳。
 * @returns 中文日期与24小时时间。
 */
export function paperDate(time: number): string {
  return new Date(time).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
}

/**
 * 生成带BOM与CRLF的CSV，文本公式前缀以单引号保护。
 * @param rows - 包含表头的全部导出行，数值类型保持数值。
 * @returns 可交给表格软件读取的CSV内容。
 */
export function paperCsv(rows: readonly (readonly (string | number)[])[]): string {
  return '\ufeff' + rows.map(row => row.map((value) => {
    if (typeof value === 'number') return String(value)
    const safe = /^(?:[\s\u0000-\u0008\u000e-\u001f]*[=+\-@]|[\t\r\n])/u.test(value) ? "'" + value : value
    return /[",\r\n]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
  }).join(',')).join('\r\n')
}

/**
 * 下载当前CSV并释放临时链接与URL；失败抛给调用方展示。
 * @param document - 发起下载的浏览器文档。
 * @param filename - 下载文件名。
 * @param rows - 包含表头及原始单位的全部导出行。
 * @returns 无返回值；链接立即释放，URL在下一任务释放。
 */
export function downloadPaperCsv(document: Document, filename: string, rows: readonly (readonly (string | number)[])[]): void {
  const browser = document.defaultView
  if (browser === null || typeof browser.URL.createObjectURL !== 'function') throw new Error(paperUiText.downloadUnavailable)
  const urlApi = browser.URL
  const url = urlApi.createObjectURL(new browser.Blob([paperCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.hidden = true
  try {
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    browser.setTimeout(() => { urlApi.revokeObjectURL(url) }, 0)
  }
}
