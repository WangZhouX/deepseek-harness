/** 单项指标实际依赖的来源诊断；身份沿用真实请求参数或响应元数据。 */
import type { CandleInterval } from '@deepseek-ai/dsh-host-market-binance'
import type { IndicatorFrame, IndicatorInstance, IndicatorSupplementalSource } from './indicators/types.ts'
import type { IndicatorQuerySource } from './indicator-query-types.ts'

function higherIntervals(instance: IndicatorInstance): readonly CandleInterval[] {
  if (instance.kind === 'previous-levels' || instance.kind === 'higher-candles' || instance.kind === 'pivots' || instance.kind === 'key-levels') {
    return [instance.parameters.period]
  }
  if (instance.kind === 'mtf-macd' || instance.kind === 'mtf-supertrend') return [instance.parameters.timeframe]
  if (instance.kind === 'multi-timeframe-structure') {
    return [...new Set([instance.parameters.period1, instance.parameters.period2, instance.parameters.period3])]
  }
  return []
}

function supplemental(
  role: IndicatorQuerySource['role'], source: Pick<IndicatorSupplementalSource<never>, 'status' | 'error'> | undefined,
  identity: Pick<IndicatorQuerySource, 'product' | 'symbol' | 'interval' | 'underlying'>, observedAt: number | null,
): IndicatorQuerySource {
  return { role, ...identity, status: source?.status ?? 'loading', error: source?.error ?? null, observedAt }
}

/**
 * 仅返回当前指标依赖的基础、预热、高周期或辅助来源，不复制其他指标的来源错误。
 * @param instance - 已解析参数的单个指标实例。
 * @param frame - 保留实际来源状态、响应身份和观察时间的本次输入。
 * @returns 固定字段的真实来源诊断；缺少观察元数据时不会用求值时钟补齐。
 */
export function projectIndicatorQuerySources(instance: IndicatorInstance, frame: IndicatorFrame): IndicatorQuerySource[] {
  const base = frame.market
  const identity = { product: base.product, symbol: base.symbol, interval: base.interval, underlying: null }
  const sources: IndicatorQuerySource[] = [
    { role: 'base', ...identity, status: base.source.status, error: base.source.error, observedAt: base.updatedAt },
    { role: 'history', ...identity, status: frame.historyStatus, error: frame.historyError, observedAt: null },
  ]
  for (const interval of higherIntervals(instance)) {
    const source = frame.sources.find(candidate => candidate.interval === interval)
    sources.push({ role: 'higher', ...identity, interval, status: source?.status ?? 'loading',
      error: source?.error ?? null, observedAt: source?.observedAt ?? null })
  }
  const auxiliary = frame.supplemental
  switch (instance.kind) {
    case 'footprint':
    case 'footprint-statistics':
    case 'swing-volume-profile':
    case 'tpo': {
      const source = auxiliary?.trades
      sources.push(supplemental('trades', source, { product: source?.data?.product ?? base.product,
        symbol: source?.data?.symbol ?? base.symbol, interval: null, underlying: null }, null))
      break
    }
    case 'large-orders':
    case 'orderbook-profile':
    case 'liquidity-heatmap':
    case 'limit-order-heatmap':
    case 'large-order-net-positions': {
      const source = auxiliary?.depth
      const observedAt = source?.data?.snapshots.reduce<number | null>((latest, snapshot) =>
        latest === null ? snapshot.observedAt : Math.max(latest, snapshot.observedAt), null) ?? null
      sources.push(supplemental('depth', source, { product: source?.data?.product ?? base.product,
        symbol: source?.data?.symbol ?? base.symbol, interval: null, underlying: null }, observedAt))
      break
    }
    case 'spot-net-inflow': {
      const source = auxiliary?.spot
      sources.push(supplemental('spot', source, { product: 'spot', symbol: source?.data?.symbol ?? base.symbol,
        interval: base.interval, underlying: null }, source?.data?.updatedAt ?? null))
      break
    }
    case 'max-pain': {
      const source = auxiliary?.options
      sources.push(supplemental('options', source, { product: 'options', symbol: null, interval: null,
        underlying: source?.data?.underlying ?? base.contract.baseAsset }, source?.data?.observedAt ?? null))
      break
    }
    case 'smt-divergence': {
      const source = auxiliary?.reference
      sources.push(supplemental('reference', source, { product: source?.data?.product ?? base.product,
        symbol: source?.data?.symbol ?? instance.parameters.peerSymbol, interval: source?.data?.interval ?? base.interval,
        underlying: null }, source?.data?.updatedAt ?? null))
      break
    }
    // 其他指标只消费基础、预热或上述明确周期来源。
    default: break
  }
  return sources
}
