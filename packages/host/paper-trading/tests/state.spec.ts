import { describe, expect, it } from 'vitest'
import { initialState } from '../src/state.ts'

describe('初始模拟账本', () => {
  it('以可JSON持久化的空账户与版本开始', () => {
    expect(initialState(1000)).toEqual({
      version: 1, revision: 0, sequence: 0, updatedAt: 1000, account: null,
      positions: [], orders: [], trades: [], ledger: [], risk: [], equity: [],
      peakEquity: '0', maxDrawdownPercent: '0', equityTruncated: false,
    })
    expect(JSON.parse(JSON.stringify(initialState(1000)))).toEqual(initialState(1000))
  })
})
