/** 交易工作台的中文词典，也是英文回退和词条类型的来源。 */

/** 欢迎页与侧栏入口使用的中文文案。 */
export const zh = {
  'panel.title': '交易工作台',
  'panel.status': '行情入口',
  'welcome.title': '欢迎使用交易工作台',
  'welcome.description': '使用 DSH 的智能体对话与团队，在独立行情页面查看市场。',
  'welcome.scope': '点击侧栏底部“查看行情”，在右侧浏览器查看合约分类、涨幅榜和跌幅榜，同时保留智能体对话。',
  'market.open': '查看行情',
  'market.opening': '正在打开行情…',
  'market.failed': '无法打开行情：{message}',
} as const

/** 交易工作台词条的完整键集合。 */
export type TradingKey = keyof typeof zh
