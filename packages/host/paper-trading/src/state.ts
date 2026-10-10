/** 可持久化的模拟账本状态；数值金额始终为十进制文本。 */
import type { PaperAsset, PaperEquityPoint, PaperLedgerEntry, PaperOrder, PaperPosition, PaperRecordId, PaperRiskEvent, PaperTrade } from './types.ts'

/** 结算账户的已提交现金；占用保证金由持仓与委托计算。 */
export interface EngineAccount {
  id: PaperRecordId
  name: string
  asset: PaperAsset
  initialCapital: string
  balance: string
  createdAt: number
}

/** 剩余入场成本用于部分平仓，避免均价除法的舍入累计。 */
export interface EnginePosition extends PaperPosition {
  entryNotional: string
  entryFees: string
  markObservedAt: number
}

/** 挂单保存独立保证金与手续费预留。 */
export interface EngineOrder extends PaperOrder {
  leverage: number
  reservedMargin: string
  reservedFee: string
}

/** 平仓损益与入场成交明确分离。 */
export interface EngineTrade extends PaperTrade {
  realizedPnl: string | null
  entryFee: string | null
}

/** 版本1的完整共享账本；历史只在投影时裁剪。 */
export interface EngineState {
  version: 1
  revision: number
  sequence: number
  updatedAt: number
  account: EngineAccount | null
  positions: EnginePosition[]
  orders: EngineOrder[]
  trades: EngineTrade[]
  ledger: PaperLedgerEntry[]
  risk: PaperRiskEvent[]
  equity: PaperEquityPoint[]
  peakEquity: string
  maxDrawdownPercent: string
  equityTruncated: boolean
}

/**
 * 创建尚未分配资金的共享账本。
 * @param now - 创建时刻的Unix毫秒。
 * @returns 可直接JSON持久化的空账本。
 */
export function initialState(now: number): EngineState {
  return {
    version: 1, revision: 0, sequence: 0, updatedAt: now, account: null,
    positions: [], orders: [], trades: [], ledger: [], risk: [], equity: [],
    peakEquity: '0', maxDrawdownPercent: '0', equityTruncated: false,
  }
}
