/** 检查包 README 及登记的中文应用 README 的概述长度。 */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHINESE_PROJECT_READMES, projectReadmeLanguage } from './project-readme-language.ts'

const root = resolve(import.meta.dirname, '..')

/** 概述使用 `wc -w` 计数时允许的最大词数。 */
export const MAX_PACKAGE_README_SUMMARY_WORDS = 100

const PACKAGE_README_PATTERNS = [
  'packages/README.md',
  'packages/*/README.md',
  'packages/*/*/README.md',
  ...CHINESE_PROJECT_READMES,
] as const

/** `wc -w` equivalent used by the documentation budget gate. */
function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length
}

/** Extract one H2 section body without consuming the next H2. */
function h2Body(source: string, heading: string): string | undefined {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const match = new RegExp(`^## ${escaped}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'mu').exec(source)
  return match?.[1]?.trim()
}

/** Read the package README kind for a diagnostic template link. */
function readKind(source: string): string | undefined {
  return /^kind:\s*["']?([a-z-]+)["']?\s*$/mu.exec(source)?.[1]
}

/**
 * 检查单篇 README 的概述是否缺失或超长。
 * @param file - 仓库相对 README 路径。
 * @param source - 完整 README 正文。
 * @returns 按文档语言返回的缺失或超长诊断。
 */
export function packageReadmeSummaryErrors(file: string, source: string): string[] {
  const chinese = projectReadmeLanguage(file) === 'zh'
  const heading = chinese ? '概述' : 'Summary'
  const summary = h2Body(source, heading)
  if (summary === undefined) {
    return [chinese ? `${file}: 缺少 \`## ${heading}\`` : `${file}: missing \`## ${heading}\``]
  }

  const words = countWords(summary)
  if (words <= MAX_PACKAGE_README_SUMMARY_WORDS) return []

  const kind = readKind(source)
  const template = kind === undefined
    ? '.agents/skills/dsh-doc/templates/'
    : `.agents/skills/dsh-doc/templates/${kind}.md`
  if (chinese) {
    return [`${file}: 概述包含 ${String(words)} 个词；上限为 ${String(MAX_PACKAGE_README_SUMMARY_WORDS)}。请参考 .agents/skills/dsh-doc/SKILL.md 与 ${template}。`]
  }
  return [
    `${file}: Summary has ${String(words)} words; the limit is ${String(MAX_PACKAGE_README_SUMMARY_WORDS)}. Read .agents/skills/dsh-doc/SKILL.md and ${template} before rewriting it.`,
  ]
}

/** 查找模板覆盖的包 README 与精确登记的中文应用 README。 */
function packageReadmes(repositoryRoot: string): string[] {
  return [...new Set(PACKAGE_README_PATTERNS
    .flatMap(pattern => globSync(pattern, { cwd: repositoryRoot, exclude: ['**/node_modules/**'] }))
    .map(file => file.replaceAll('\\', '/')))]
    .sort()
}

/**
 * 扫描仓库内受管理的 README 并检查概述。
 * @param repositoryRoot - 仓库或测试目录的绝对路径。
 * @returns 缺失、过长或空扫描的诊断。
 */
export function packageReadmeSummaryViolations(repositoryRoot: string): string[] {
  const files = packageReadmes(repositoryRoot)
  return files.length === 0
    ? ['未发现受管理的 README；扫描范围为空或被缩小']
    : files.flatMap(file => packageReadmeSummaryErrors(file, readFileSync(resolve(repositoryRoot, file), 'utf8')))
}

if (import.meta.main) {
  const files = packageReadmes(root)
  const failures = packageReadmeSummaryViolations(root)

  if (failures.length > 0) {
    console.error('verify-package-readme-summaries: violations found:')
    for (const failure of failures) console.error(`  ${failure}`)
    process.exitCode = 1
  } else {
    console.log(`verify-package-readme-summaries: ${String(files.length)} 篇 README 的概述均不超过 ${String(MAX_PACKAGE_README_SUMMARY_WORDS)} 个词。`)
  }
}
