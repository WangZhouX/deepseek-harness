// @vitest-environment jsdom
/** 模拟交易共享显示与文件导出的浏览器行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadPaperCsv, escapePaperHtml, paperCsv, paperDate, paperMoney, paperNumber } from '../src/web/paper-ui.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('模拟交易统一显示', () => {
  it('转义文本及属性中的HTML字符，并保留普通中文', () => {
    expect(escapePaperHtml('<账户 a="1" b=\'2\'>&余额')).toBe('&lt;账户 a=&quot;1&quot; b=&#39;2&#39;&gt;&amp;余额')
    expect(escapePaperHtml('普通文字')).toBe('普通文字')
  })

  it('缺失值与实际零值分开，并按指定位数显示分组数字', () => {
    expect(paperNumber(null)).toBe('—')
    expect(paperNumber(0)).toBe('0.00')
    expect(paperNumber(1234.567)).toBe('1,234.57')
    expect(paperNumber(-12.345, 3)).toBe('-12.345')
    expect(paperNumber(12, 0)).toBe('12')
    expect(paperMoney(null, 'USDT')).toBe('—')
    expect(paperMoney(1234.5, 'USDT')).toBe('1,234.50 USDT')
  })

  it('小额手续费和币本位余额保留最多八位精度', () => {
    expect(paperMoney(0.0001, 'BTC')).toBe('0.0001 BTC')
    expect(paperMoney(-0.00000001, 'BTC')).toBe('-0.00000001 BTC')
  })

  it('日期包含浏览器本地年月日与完整时分秒', () => {
    const date = new Date(2026, 9, 10, 14, 3, 4)
    expect(paperDate(date.getTime())).toBe('2026/10/10 14:03:04')
  })
})

describe('模拟交易CSV', () => {
  it('使用BOM和CRLF，转义逗号、引号及单元格换行', () => {
    expect(paperCsv([['合约', '备注'], ['BTC,USDT', '他说"买入"\n下一行'], ['普通', '回车\r换行']]))
      .toBe('\ufeff合约,备注\r\n"BTC,USDT","他说""买入""\n下一行"\r\n普通,"回车\r换行"')
    expect(paperCsv([])).toBe('\ufeff')
    expect(paperCsv([[]])).toBe('\ufeff')
  })

  it('文本公式和前导控制字符作为文本导出，负数数值保持数值', () => {
    expect(paperCsv([['=SUM(1)', '+1', '-12', '@SUM(1)', '  =1', '\t内容', '\r内容', '\n内容', -12, 0, '安全']]))
      .toBe('\ufeff\'=SUM(1),\'+1,\'-12,\'@SUM(1),\'  =1,\'\t内容,"\'\r内容","\'\n内容",-12,0,安全')
  })

  it('生成正确文件，下载后移除临时链接并释放URL', async () => {
    vi.useFakeTimers()
    let file: Blob | undefined
    const create = vi.fn((blob: Blob) => { file = blob; return 'blob:paper-export' })
    const revoke = vi.fn<(url: string) => void>()
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.isConnected).toBe(true)
      expect(this.download).toBe('账户.csv')
      expect(this.href).toBe('blob:paper-export')
    })
    downloadPaperCsv(document, '账户.csv', [['余额', 12]])
    expect(click).toHaveBeenCalledOnce()
    expect(file?.type).toBe('text/csv;charset=utf-8')
    expect(file?.size).toBe(12)
    expect(document.querySelector('a')).toBeNull()
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:paper-export')
    vi.useRealTimers()
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.addEventListener('load', () => {
        if (typeof reader.result === 'string') resolve(reader.result)
        else reject(new Error('导出内容不是文本'))
      })
      reader.addEventListener('error', () => { reject(new Error('无法读取导出内容', { cause: reader.error })) })
      reader.readAsText(file!)
    })
    expect(content).toBe('余额,12')
  })

  it('点击失败仍释放资源，并把错误交给调用方反馈', () => {
    vi.useFakeTimers()
    const revoke = vi.fn<(url: string) => void>()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:failed-export', revokeObjectURL: revoke })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('下载被阻止') })
    expect(() => { downloadPaperCsv(document, '账户.csv', []) }).toThrow('下载被阻止')
    expect(document.querySelector('a')).toBeNull()
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:failed-export')
  })

  it('延迟释放使用创建文件时的URL对象', () => {
    vi.useFakeTimers()
    const revoke = vi.fn<(url: string) => void>()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:original-export', revokeObjectURL: revoke })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    downloadPaperCsv(document, '账户.csv', [])
    vi.stubGlobal('URL', {})
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:original-export')
  })

  it('浏览器不支持下载或文档没有窗口时明确失败', () => {
    vi.stubGlobal('URL', {})
    expect(() => { downloadPaperCsv(document, '账户.csv', []) }).toThrow('浏览器暂不支持 CSV 下载。')
    expect(() => { downloadPaperCsv(document.implementation.createHTMLDocument(), '账户.csv', []) })
      .toThrow('浏览器暂不支持 CSV 下载。')
  })

  it('URL创建失败不遗留链接，并保留原始错误', () => {
    vi.stubGlobal('URL', { createObjectURL: () => { throw new Error('无法创建文件') } })
    expect(() => { downloadPaperCsv(document, '账户.csv', []) }).toThrow('无法创建文件')
    expect(document.querySelector('a')).toBeNull()
  })
})
