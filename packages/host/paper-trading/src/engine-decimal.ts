/** 账本使用独立的十进制设置，除法保留40位并在全部平仓时释放余数。 */
import Big from 'big.js'
import type { EngineState } from './state.ts'

const Decimal = Big()
Decimal.DP = 40
Decimal.RM = Decimal.roundHalfUp
Decimal.NE = -1000000
Decimal.PE = 1000000

/** 精确的现金、未实现损益与占用资金。 */
export interface EngineFinances {
  balance: Big
  unrealized: Big
  margin: Big
  frozen: Big
  equity: Big
  available: Big
}

/**
 * 构造账本专用十进制值。
 * @param value - 经过请求或报价解析的十进制值。
 * @returns 不共享全局精度设置的值。
 */
export function decimal(value: Big.BigSource): Big {
  return new Decimal(value)
}

/**
 * 汇总十进制字段。
 * @param values - 有符号金额集合。
 * @returns 精确加总结果。
 */
export function sum(values: readonly string[]): Big {
  return values.reduce((total, value) => total.plus(value), decimal(0))
}

/**
 * 读取账户现金、权益与占用资金。
 * @param state - 已提交账本。
 * @returns 单一结算币的十进制资金汇总。
 */
export function finances(state: EngineState): EngineFinances {
  const unrealized = sum(state.positions.map(position => position.unrealizedPnl))
  const balance = decimal(state.account === null ? '0' : state.account.balance)
  const margin = sum(state.positions.map(position => position.margin))
  const frozen = sum(state.orders.filter(order => order.status === 'new').map(order => decimal(order.reservedMargin).plus(order.reservedFee).toFixed()))
  const equity = balance.plus(unrealized)
  return { balance, unrealized, margin, frozen, equity, available: equity.minus(margin).minus(frozen) }
}
