/** 侧栏交易入口使用的共享装饰图标。 */
import { IconPlanOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * 按侧栏提供的尺寸渲染图标；导航名称由侧栏负责。
 * @param props - 侧栏派生的图标属性。
 * @returns 共享的装饰图标。
 */
export function TradingIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconPlanOutlineRegular size={size} />
}
