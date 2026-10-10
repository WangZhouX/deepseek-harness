/** 指标目录保留完整入口，显示名称对应真实来源，可用配置互不共享。 */
import { describe, expect, it } from 'vitest'
import type { IndicatorKind } from '../src/indicators/types.ts'
import { createIndicatorInstance, indicatorDefinitions, indicatorName } from '../src/web/indicator-catalog.ts'

const featuredNames = [
  'SMC结构', '波段成交量分布与回归', '扫单反转组合', '多周期结构面板', 'ICT交易结构', 'Wyckoff结构', '自动谐波',
  '形态识别', '缠论分析', '道氏趋势', '订单流足迹图', '足迹图统计', '超级趋势', '大额挂单', '每日主力筹码分布图',
  '主力筹码分布图', '资金净流入(合约)', '现货主动买卖成交额差', '持仓 Delta 分布图', 'TPO', '盘口挂单分布', '盘口采样热图',
  '挂单量热力', 'OI/CVD 流动性地图', '清算热图', '爆仓清算地图', '历史爆仓分布图', 'VWAP', '清算水平',
  '币安期权最大痛点', 'Galton 成交量分布', '净多头', '净空头', '大额买卖挂单差', '关键水平线', 'Hyperliquid鲸鱼仓位',
  'CVD背离共振', 'FVG（公允价值缺口）', 'UT Bot', '吊灯止损', '支撑阻力区域与强度', '指标背离', 'AlphaTrend',
  '开盘区间突破', '枢轴超级趋势', 'HalfTrend', '前高前低', '趋势线突破', '高周期K线', 'SMT背离',
]
const classicNames = ['TD', '成交量', 'MACD', 'MA', 'EMA', 'BOLL', 'KDJ', 'RSI', 'ATR', 'OBV', '多空指数(BBI)',
  '赫尔移动平均线(HMA)', '顾比复合均线(GMMA)', '简单移动平均线(SMA)', '顺势指标(CCI)', '资金流量指标(MFI)',
  '威廉指标(WR)', '趋向指标(DMI)', '随机相对强弱指标(STOCH RSI)', '慢速随机指标(SKDJ)', 'ATR通道', 'ZigZag波段',
  '日内突破线', '多指标确认系统', 'BS波动率通道', '纳达拉亚-沃森包络', '网格可视化', '多周期超级趋势',
  'Keltner通道', '抛物线SAR', '唐奇安通道', '线性回归通道', '一目均衡表', '枢轴点(Pivots)', '自动斐波那契',
  '艾略特波浪', 'ADX平均趋向', '动量震荡器AO', '变动率ROC', '量比', '资金流量CMF', 'Fisher变换', '挤压动量(Squeeze)',
  '波浪趋势(WaveTrend)', 'SMI Ergodic振荡器', '三角移动平均线(TMA)', 'Williams Vix Fix', 'MACD多周期', 'QQE', '资金流量VFI', '分时成交量惊喜']
const kinds: readonly IndicatorKind[] = ['volume', 'ma', 'ema', 'boll', 'macd', 'kdj', 'rsi', 'atr', 'obv',
  'vwap', 'supertrend', 'fvg', 'chandelier', 'previous-levels', 'higher-candles',
  'bbi', 'hma', 'gmma', 'sma', 'cci', 'mfi', 'wr', 'dmi', 'stoch-rsi', 'skdj', 'atr-channel', 'nw-envelope', 'mtf-supertrend',
  'keltner', 'sar', 'donchian', 'linreg-channel', 'ichimoku', 'pivots', 'adx', 'ao', 'roc', 'volume-ratio', 'cmf', 'fisher',
  'squeeze', 'wavetrend', 'smi-ergodic', 'tma', 'vix-fix', 'mtf-macd', 'qqe', 'vfi']
const newFeatured: readonly IndicatorKind[] = ['ut-bot', 'alphatrend', 'halftrend', 'pivot-supertrend', 'support-resistance',
  'indicator-divergence', 'trendline-breakout', 'dow', 'sweep-reversal', 'patterns', 'opening-range', 'key-levels',
  'futures-net-inflow', 'cvd-divergence', 'multi-timeframe-structure']
const freeFeatured: readonly IndicatorKind[] = ['swing-volume-profile', 'footprint', 'footprint-statistics', 'large-orders',
  'spot-net-inflow', 'tpo', 'orderbook-profile', 'liquidity-heatmap', 'limit-order-heatmap', 'large-order-net-positions',
  'max-pain', 'smt-divergence']

describe('完整指标目录', () => {
  it('新增多周期超级趋势分别配置多空颜色，旧超级趋势保留一色偏好', () => {
    expect(createIndicatorInstance('mtf-supertrend').colors).toEqual(['#109e7c', '#e84d64'])
    expect(createIndicatorInstance('supertrend').colors).toEqual(['#109e7c'])
  })

  it('保留50特色和51经典，75项可用且每项未开放原因明确', () => {
    expect(indicatorDefinitions).toHaveLength(101)
    expect(indicatorDefinitions.filter(item => item.category === 'featured').map(item => item.name)).toEqual(featuredNames)
    expect(indicatorDefinitions.filter(item => item.category === 'classic').map(item => item.name))
      .toEqual(classicNames)
    expect(new Set(indicatorDefinitions.map(item => item.id)).size).toBe(101)
    const available = indicatorDefinitions.filter(item => item.availability === 'available')
    expect(available).toHaveLength(75)
    expect(available.filter(item => item.category === 'featured')).toHaveLength(33)
    expect(new Set(available.map(item => item.kind))).toEqual(new Set([...kinds, ...newFeatured, ...freeFeatured]))
    for (const item of available) {
      expect(item.id).toBe(item.kind)
      expect(item.reason).toBeNull()
      expect(item.placement).toMatch(/^(overlay|pane)$/)
      expect(item.algorithmVersion).toBe(1)
    }
    const unavailable = indicatorDefinitions.filter(item => item.availability !== 'available')
    expect(unavailable).toHaveLength(26)
    for (const item of unavailable) {
      expect(item.reason?.length).toBeGreaterThan(10)
      expect(item.kind).toBeNull()
      expect(item.placement).toBeNull()
      expect(item.algorithmVersion).toBeNull()
    }
    expect(indicatorDefinitions.find(item => item.id === 'smc')?.availability).toBe('rules')
    expect(indicatorDefinitions.find(item => item.id === 'hyperliquid-whales')?.reason).toContain('Hyperliquid')
    const deferredClassic = unavailable.filter(item => item.category === 'classic')
    expect(deferredClassic).toHaveLength(9)
    expect(deferredClassic.every(item => item.availability === 'rules')).toBe(true)
    expect(deferredClassic.map(item => item.name)).toEqual(['TD', 'ZigZag波段', '日内突破线', '多指标确认系统', 'BS波动率通道',
      '网格可视化', '自动斐波那契', '艾略特波浪', '分时成交量惊喜'])
    expect(indicatorDefinitions).toMatchSnapshot()
  })

  it.each([...kinds, ...newFeatured, ...freeFeatured])('%s 默认参数与曲线颜色数量对应，多个实例不共享可变对象', (kind) => {
    const first = createIndicatorInstance(kind)
    const second = createIndicatorInstance(kind)
    expect(first).toEqual(second)
    expect(first).not.toBe(second)
    expect(first.colors).not.toBe(second.colors)
    expect(first.parameters).not.toBe(second.parameters)
    expect(first.visible).toBe(true)
    expect(first.lineWidth).toBe(2)
    expect(indicatorName(kind)).toBe(indicatorDefinitions.find(item => item.kind === kind)?.name)
    expect(first).toMatchSnapshot()
  })
})
