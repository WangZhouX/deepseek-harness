/** 交易项目的中文 README 使用精确路径登记，其他文档保留现有语言规则。 */

/** 按中文规范维护且不需要英文副本的项目 README。 */
export const CHINESE_PROJECT_READMES = [
  'apps/trading-web/README.md',
  'packages/client/ui-trading/README.md',
  'packages/host/market-binance/README.md',
  'packages/host/market-web/README.md',
  'packages/host/paper-trading/README.md',
] as const

/**
 * 查询新增项目 README 的规范语言。
 * @param file - 仓库相对文档路径，支持两种路径分隔符。
 * @returns 登记文档使用中文，其余文档沿用英文。
 */
export function projectReadmeLanguage(file: string): 'en' | 'zh' {
  return CHINESE_PROJECT_READMES.some(path => path === file.replaceAll('\\', '/')) ? 'zh' : 'en'
}

/**
 * 返回短形式模型体验说明的完整句子规则。
 * @param file - 仓库相对 README 路径。
 * @param kind - 经审计的模型影响分类。
 * @returns 要求明确说明原因及句末标点的正则表达式。
 */
export function shortModelExperienceSentencePattern(file: string, kind: 'none' | 'indirect'): RegExp {
  if (projectReadmeLanguage(file) === 'zh') {
    return kind === 'none' ? /^无，因为.+。$/u : /^间接影响，通过.+。$/u
  }
  return kind === 'none' ? /^None, as .+\.$/u : /^Indirectly, through .+\.$/u
}
