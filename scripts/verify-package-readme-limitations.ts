/**
 * Doc-sync gate for the canonical package-README limitations section. It scans
 * package manifests, rejects missing or variant sections, and requires one
 * top-level bullet; audited packages in {@link NO_LIMITATIONS} must omit it.
 * The archived [limitations gate record](../.agents/notes/archived/process/2026-07-10-readme-known-limitations-gate.md)
 * documents the original decision.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { markdownHeadingLines, markdownProseLines } from './markdown.ts'
import { CHINESE_PROJECT_READMES, projectReadmeLanguage } from './project-readme-language.ts'

const root = resolve(import.meta.dirname, '..')

/** The one canonical section heading, required verbatim as an h2. */
const CANONICAL = '## Known Limitations and Deferred Work'

/** Packages audited as having no limitations section, keyed by repo-relative directory. */
const NO_LIMITATIONS: Readonly<Record<string, string>> = {
  'packages/util/brand': 'Stateless nominal-string and canonical-key helpers have no deferred work.',
}

/** A heading that reads as a limitations section — canonical or drifted. */
function isLimitationsLike(headingText: string, chinese = false): boolean {
  return (
    (chinese && /已知限制|后续工作|延后工作|不包含的功能/u.test(headingText))
    || /\blimitations?\b/i.test(headingText)
    || /deferred work/i.test(headingText)
    || /what is not here/i.test(headingText)
    || /^deferred\b/i.test(headingText)
    || /^non-goals?\b/i.test(headingText)
  )
}

/**
 * 检查单篇 README 的限制章节标题、唯一性和顶层条目。
 * @param readme - 仓库相对 README 路径。
 * @param source - 完整 Markdown 正文。
 * @returns 按文档语言返回的检查诊断。
 */
export function packageReadmeLimitationsErrors(readme: string, source: string): string[] {
  const chinese = projectReadmeLanguage(readme) === 'zh'
  const canonical = chinese ? '## 已知限制和后续工作' : CANONICAL
  const lines = markdownProseLines(source)
  const headings = markdownHeadingLines(source)
  const limitations = headings.filter(heading => isLimitationsLike(heading.text, chinese))
  const heading = limitations.at(0)
  if (heading === undefined) {
    return [chinese
      ? `${readme}: 缺少 \`${canonical}\` 章节`
      : `${readme}: missing the \`${canonical}\` section (a package with genuinely nothing to declare joins NO_LIMITATIONS in scripts/verify-package-readme-limitations.ts instead)`]
  }
  if (limitations.length > 1) {
    return [chinese
      ? `${readme}: 存在 ${String(limitations.length)} 个限制章节；仅保留一个 \`${canonical}\` 章节`
      : `${readme}: ${limitations.length} limitations-like headings (lines ${limitations.map(line => line.index).join(', ')}) — keep exactly one \`${canonical}\` section`]
  }
  if (heading.depth !== 2 || heading.raw.trimEnd() !== canonical) {
    return [chinese
      ? `${readme}:${heading.index}: 标题不规范 ${JSON.stringify(heading.raw)}；请使用 \`${canonical}\``
      : `${readme}:${heading.index}: non-canonical heading ${JSON.stringify(heading.raw)} — use \`${canonical}\``]
  }
  const headingAt = lines.findIndex(line => line.index === heading.index)
  const body = lines.slice(headingAt + 1)
  const headingLines = new Set(headings.map(entry => entry.index))
  const end = body.findIndex(line => headingLines.has(line.index))
  const section = end === -1 ? body : body.slice(0, end)
  if (section.some(line => /^- /.test(line.raw))) return []
  return [chinese
    ? `${readme}:${heading.index}: \`${canonical}\` 章节缺少顶层 \`- \` 条目`
    : `${readme}:${heading.index}: the \`${canonical}\` section has no top-level \`- \` bullet — state the limitations, or whitelist the package if there are genuinely none`]
}

if (import.meta.main) {
  const packageJsons = [...new Set(globSync([
    'packages/*/*/package.json',
    ...CHINESE_PROJECT_READMES.map(file => file.replace(/README\.md$/u, 'package.json')),
  ], { cwd: root }).map(path => path.split(sep).join('/')))].sort()
  const scannedPackages = new Set(packageJsons.map(path => path.slice(0, -'/package.json'.length)))
  const failures: string[] = []

  for (const [entry, reason] of Object.entries(NO_LIMITATIONS)) {
    if (!scannedPackages.has(entry)) {
      failures.push(`whitelist entry ${entry} does not name a scanned package — renamed or removed? update NO_LIMITATIONS in scripts/verify-package-readme-limitations.ts in the same change`)
    }
    if (reason.trim().length === 0) {
      failures.push(`whitelist entry ${entry} has no justification — state why a limitations section would be empty boilerplate`)
    }
  }

  for (const pkg of scannedPackages) {
    const readme = `${pkg}/README.md`
    if (!existsSync(resolve(root, readme))) {
      const canonical = projectReadmeLanguage(readme) === 'zh' ? '## 已知限制和后续工作' : CANONICAL
      failures.push(`${readme}: package manifest has no sibling README with the \`${canonical}\` section`)
      continue
    }
    const source = readFileSync(resolve(root, readme), 'utf8')
    const headings = markdownHeadingLines(source)
    const limitations = headings.filter(heading => isLimitationsLike(heading.text))

    if (Object.hasOwn(NO_LIMITATIONS, pkg)) {
      for (const heading of limitations) {
        failures.push(`${readme}:${heading.index}: whitelisted as having no known limitations, but carries ${JSON.stringify(heading.raw)} — drop the section or remove the package from NO_LIMITATIONS`)
      }
      continue
    }

    failures.push(...packageReadmeLimitationsErrors(readme, source))
  }

  if (failures.length > 0) {
    console.error('verify-package-readme-limitations: violations found:')
    for (const failure of failures) console.error(`  ${failure}`)
    process.exit(1)
  }

  console.log(`verify-package-readme-limitations: ${scannedPackages.size} package READMEs checked (${Object.keys(NO_LIMITATIONS).length} whitelisted), all conform.`)
}
