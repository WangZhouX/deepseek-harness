/** 仅通过派生属性展示中文欢迎页，不持有交易业务数据。 */
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import css from './TradingPage.module.css'

type TradingPageProps = PropsRuntime<'main'> & PropsLocale<'trading'>

/**
 * 展示交易工作台的欢迎信息和当前功能范围。
 * @param props - 主面板与语言服务派生的属性。
 * @returns 中文交易工作台欢迎页。
 */
export function TradingPage({ t }: TradingPageProps) {
  return (
    <section className={css.page} aria-labelledby="trading-title">
      <div className={css.content}>
        <header className={css.heading}>
          <h1 id="trading-title">{t('panel.title')}</h1>
          <Tag tone="neutral">{t('panel.status')}</Tag>
        </header>
        <div className={css.welcome}>
          <h2>{t('welcome.title')}</h2>
          <p className={css.description}>{t('welcome.description')}</p>
          <p className={css.scope}>{t('welcome.scope')}</p>
        </div>
      </div>
    </section>
  )
}
