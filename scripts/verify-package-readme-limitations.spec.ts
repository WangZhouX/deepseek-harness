/** 中文限制章节仍要求唯一规范标题与顶层条目。 */

import { describe, expect, it } from 'vitest'
import { packageReadmeLimitationsErrors } from './verify-package-readme-limitations.ts'

describe('中文项目的已知限制', () => {
  const file = 'packages/client/ui-trading/README.md'

  it('接受规范中文标题与顶层限制条目', () => {
    expect(packageReadmeLimitationsErrors(file, '## 已知限制和后续工作\n\n- 尚未接入行情。\n')).toEqual([])
  })

  it.each([
    ['## Known Limitations and Deferred Work\n\n- Missing data.\n', '标题不规范'],
    ['## 已知限制\n\n- 尚未接入行情。\n', '标题不规范'],
    ['### 已知限制和后续工作\n\n- 尚未接入行情。\n', '标题不规范'],
    ['## 已知限制和后续工作\n\n尚未接入行情。\n', '缺少顶层'],
    ['## 已知限制和后续工作\n\n- 一。\n\n## 已知限制\n\n- 二。\n', '存在 2 个'],
    ['## 已知限制和后续工作\n\n- 一。\n\n## Known Limitations and Deferred Work\n\n- Two.\n', '存在 2 个'],
  ])('拒绝不符合中文限制约定的正文 %#', (source, diagnostic) => {
    expect(packageReadmeLimitationsErrors(file, source)).toEqual([expect.stringContaining(diagnostic)])
  })

  it('英文包继续拒绝中文标题', () => {
    expect(packageReadmeLimitationsErrors('packages/client/ui-chat/README.md', '## 已知限制和后续工作\n\n- 一。\n'))
      .toEqual([expect.stringContaining('missing the `## Known Limitations and Deferred Work` section')])
  })
})
