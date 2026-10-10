/** 行情与模拟交易共用品牌和主导航；工具内容由内部页面提供。 */
import { text } from './locale.ts'
import { paperUrl } from './paper-navigation.ts'

/**
 * 渲染共用页头；行情页负责数据与排行的筛选地址和高亮。
 * @param section - 当前主导航栏目。
 * @param tools - 内部页面生成的可信工具 HTML。
 * @returns 包含品牌、主导航和工具区的页头 HTML。
 */
export function renderSiteHeader(section: 'market' | 'paper', tools: string): string {
  return `<header class="site-header"><a class="brand" href="#/contracts"><svg class="brand-icon" viewBox="0 0 28 28" aria-hidden="true"><path d="M5 2v24M14 5v18M23 1v25"/><rect x="2" y="8" width="6" height="10"/><rect x="11" y="7" width="6" height="8"/><rect x="20" y="11" width="6" height="11"/></svg>${text.brand}</a>
    <nav class="top-nav" aria-label="${text.navigation}"><a href="#/contracts"${section === 'market' ? ' data-view="contracts"' : ''}>${text.dataNav}</a><a href="#/gainers"${section === 'market' ? ' data-view="gainers"' : ''}>${text.rankingNav}</a><a href="${paperUrl('overview')}"${section === 'paper' ? ' aria-current="page" class="active"' : ''}>${text.paperNav}</a></nav>
    <div class="header-tools">${tools}</div></header>`
}
