/** 中文项目文档仅覆盖明确登记的 README。 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectReadmeLanguage, shortModelExperienceSentencePattern } from './project-readme-language.ts'
import { packageReadmeSummaryErrors, packageReadmeSummaryViolations } from './verify-package-readme-summaries.ts'
import { isTranslationPairingManifestExcluded, parseTranslationPairingManifest } from './translation-pairing.ts'

describe('交易项目 README 语言', () => {
  it.each(['apps/trading-web/README.md', 'packages/client/ui-trading/README.md', 'packages/host/market-binance/README.md',
    'packages/host/market-web/README.md', 'packages/host/paper-trading/README.md'])(
    '对登记文档 %s 使用中文规则', (file) => {
      expect(projectReadmeLanguage(file)).toBe('zh')
      expect(projectReadmeLanguage(file.replaceAll('/', '\\'))).toBe('zh')
      expect(packageReadmeSummaryErrors(file, '## 概述\n\n中文工作台。\n\n## 目录\n')).toEqual([])
      expect(packageReadmeSummaryErrors(file, '## Summary\n\nEnglish summary.\n')).toEqual([
        `${file}: 缺少 \`## 概述\``,
      ])
    },
  )

  it.each([
    'apps/web/README.md',
    'apps/trading-web/docs/README.md',
    'packages/client/ui-trading-other/README.md',
    'packages/client/ui-trading/docs/README.md',
  ])('不扩大未登记文档 %s 的语言例外', (file) => {
    expect(projectReadmeLanguage(file)).toBe('en')
    expect(packageReadmeSummaryErrors(file, '## 概述\n\n中文。\n')).toEqual([
      `${file}: missing \`## Summary\``,
    ])
  })

  it('中文概述仍拒绝超出 100 个空白分隔词的正文', () => {
    const summary = Array.from({ length: 101 }, () => '词语').join(' ')
    expect(packageReadmeSummaryErrors('packages/client/ui-trading/README.md', `## 概述\n\n${summary}\n`))
      .toEqual([expect.stringContaining('概述包含 101 个词；上限为 100')])
  })

  it('中文模型体验要求说明原因并使用完整句号', () => {
    const pattern = shortModelExperienceSentencePattern('packages/client/ui-trading/README.md', 'none')
    expect(pattern.test('无，因为插件只渲染界面，不向模型发送内容。')).toBe(true)
    for (const text of ['无。', '无，因为。', '无，因为仅渲染界面', 'None, as it renders UI.']) {
      expect(pattern.test(text), text).toBe(false)
    }
    expect(shortModelExperienceSentencePattern('packages/client/ui-trading/README.md', 'indirect')
      .test('间接影响，通过已有工具输出内容。')).toBe(true)
  })

  it('英文模型体验继续使用原有原因前缀和句号', () => {
    expect(shortModelExperienceSentencePattern('packages/client/ui-chat/README.md', 'none')
      .test('None, as it renders UI.')).toBe(true)
    expect(shortModelExperienceSentencePattern('packages/client/ui-chat/README.md', 'none')
      .test('无，因为仅渲染界面。')).toBe(false)
    expect(shortModelExperienceSentencePattern('packages/client/ui-chat/README.md', 'indirect')
      .test('Indirectly, through existing tools.')).toBe(true)
  })

  it('实际扫描检查应用 README，且不会扩大到其他应用', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-trading-readme-'))
    try {
      mkdirSync(join(root, 'apps/trading-web'), { recursive: true })
      mkdirSync(join(root, 'apps/other'), { recursive: true })
      writeFileSync(join(root, 'apps/trading-web/README.md'), '# 交易应用\n')
      writeFileSync(join(root, 'apps/other/README.md'), '# 其他应用\n')
      expect(packageReadmeSummaryViolations(root)).toEqual([
        'apps/trading-web/README.md: 缺少 `## 概述`',
      ])
      writeFileSync(join(root, 'apps/trading-web/README.md'), '## 概述\n\n中文工作台。\n')
      expect(packageReadmeSummaryViolations(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('翻译例外仅覆盖项目中文规范页与应用文档子树', () => {
    const manifest = parseTranslationPairingManifest(readFileSync(join(import.meta.dirname, 'translation-pairing.manifest.json'), 'utf8'))
    for (const file of [
      'apps/trading-web/README.md', 'packages/client/ui-trading/README.md', 'apps/trading-web/docs/初始化设计.md',
      'packages/host/market-binance/README.md', 'packages/host/market-web/README.md', 'packages/host/paper-trading/README.md',
    ]) {
      expect(isTranslationPairingManifestExcluded(file, manifest), file).toBe(true)
    }
    for (const file of [
      'apps/web/README.md', 'apps/trading-web/其他文档.md', 'packages/client/ui-trading/其他文档.md',
      'packages/host/market-web-other/README.md', 'packages/host/market-binance/docs/README.md',
    ]) {
      expect(isTranslationPairingManifestExcluded(file, manifest), file).toBe(false)
    }
  })
})
