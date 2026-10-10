import { setImmediate as nextEventLoop } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CandleDataError } from '../src/candles.ts'
import { ExecutionReader, parseExecutionQuote } from '../src/execution.ts'
import { executionDepth, executionExchangeInfo, executionPremiumIndex } from './fixtures/execution.ts'

afterEach(() => { vi.restoreAllMocks() })

const symbol = 'BTCUSDT'
const observedAt = 2000
const signal = () => new AbortController().signal

function parse(
  exchangeInfo: unknown = executionExchangeInfo(),
  depth: unknown = executionDepth(),
  premiumIndex: unknown = executionPremiumIndex(),
) {
  return parseExecutionQuote(symbol, exchangeInfo, depth, premiumIndex, observedAt)
}

function metadataWith(fields: Readonly<Record<string, unknown>>) {
  const metadata = executionExchangeInfo()
  return { symbols: metadata.symbols.map(contract => ({ ...contract, ...fields })) }
}

function filterWith(filterType: string, fields: Readonly<Record<string, unknown>>) {
  const metadata = executionExchangeInfo()
  return { symbols: metadata.symbols.map(contract => ({ ...contract,
    filters: contract.filters.map(filter => filter.filterType === filterType ? { ...filter, ...fields } : filter),
  })) }
}

function expectUnavailable(exchangeInfo: unknown, depth: unknown = executionDepth(), premiumIndex: unknown = executionPremiumIndex()) {
  expect(() => parse(exchangeInfo, depth, premiumIndex)).toThrow(CandleDataError)
  expect(() => parse(exchangeInfo, depth, premiumIndex)).toThrow(expect.objectContaining({ code: 'unavailable' }))
}

describe('USD-M 执行报价解析', () => {
  it('保留盘口、标记价格和规则的原始十进制字符串', () => {
    const quote = parse(executionExchangeInfo(), {
      T: 1000, bids: [['00099.000', '02.00']], asks: [['00101.00', '3.000']],
    }, { symbol, markPrice: '00100.000', time: 1500 })
    expect(quote).toMatchObject({
      symbol, baseAsset: 'BTC', quoteAsset: 'USDT', marginAsset: 'USDT', status: 'TRADING',
      markPrice: '00100.000', observedAt, exchangeTime: 1500,
      bids: [{ price: '00099.000', quantity: '02.00' }],
      asks: [{ price: '00101.00', quantity: '3.000' }],
    })
    expect(quote.rules).toEqual({
      priceTick: '0.00000001', minPrice: '0.00000001', maxPrice: '999999999999999999.00',
      quantityStep: '0.00000001', minQuantity: '0.00000001', maxQuantity: '1000.00',
      marketQuantityStep: '0.00000001', marketMinQuantity: '0.00000001', marketMaxQuantity: '100.00', minNotional: '5.00',
    })
    expect(quote.contractType).toBe('PERPETUAL')
  })

  it('盘口按超出双精度的小数排序，不压平相邻价位', () => {
    const quote = parse()
    expect(quote.bids).toEqual([
      { price: '99.000000000000000002', quantity: '3.000' },
      { price: '99.000000000000000001', quantity: '2.000' },
    ])
    expect(quote.asks).toEqual([
      { price: '101.000000000000000001', quantity: '5.000' },
      { price: '101.000000000000000002', quantity: '4.000' },
    ])
    const depth = executionDepth()
    expect(parse(executionExchangeInfo(), {
      ...depth, bids: [...depth.bids].reverse(), asks: [...depth.asks].reverse(),
    })).toEqual(quote)
  })

  it('盘口时间可省略且交易所时间采用标记价时间，合法零数量原样保留', () => {
    expect(parse(executionExchangeInfo(), { bids: [['99', '0.000']], asks: [['101', '00']] }, {
      symbol, markPrice: '100', time: 0,
    })).toMatchObject({ exchangeTime: 0, bids: [{ quantity: '0.000' }], asks: [{ quantity: '00' }] })
  })

  it('元数据允许未知产品分类、未知筛选规则和合法零限制', () => {
    const metadata = executionExchangeInfo()
    const first = metadata.symbols[0]!
    expect(parse({ symbols: [{ ...first, contractType: 'NEW_CONTRACT_TYPE', filters: [
      ...first.filters.map(filter => ({ ...filter,
        ...('minPrice' in filter ? { minPrice: '00.000' } : {}),
        ...('minQty' in filter ? { minQty: '0' } : {}),
        ...('notional' in filter ? { notional: '0.00' } : {}),
      })), { filterType: 'NEW_FILTER', futureValue: true },
    ] }] })).toMatchObject({ contractType: 'NEW_CONTRACT_TYPE', rules: {
      minPrice: '00.000', minQuantity: '0', marketMinQuantity: '0', minNotional: '0.00',
    } })
  })

  it('未知完整代码返回 not-found', () => {
    expect(() => parse({ symbols: [] })).toThrow(CandleDataError)
    expect(() => parse({ symbols: [] })).toThrow(expect.objectContaining({ code: 'not-found' }))
  })

  it('非交易状态返回 not-found，完整代码不可由基础资产代替', () => {
    expect(() => parse(metadataWith({ status: 'SETTLING' }))).toThrow(expect.objectContaining({ code: 'not-found' }))
    expect(() => parseExecutionQuote('BTC', executionExchangeInfo(), executionDepth(), executionPremiumIndex(), observedAt))
      .toThrow(expect.objectContaining({ code: 'not-found' }))
  })

  it.each([null, [], {}, { symbols: null }, { symbols: [null] }, { symbols: [{}] }])('无效元数据不能伪造成未知合约 %j', (metadata) => {
    expectUnavailable(metadata)
  })

  it('同一完整代码出现多次时拒绝不明确的元数据', () => {
    const metadata = executionExchangeInfo()
    expectUnavailable({ symbols: [...metadata.symbols, ...metadata.symbols] })
  })

  it.each(['symbol', 'baseAsset', 'quoteAsset', 'marginAsset', 'contractType', 'status'])('必需元数据字段 %s 不得为空', (field) => {
    expectUnavailable(metadataWith({ [field]: '' }))
  })

  it.each(['PRICE_FILTER', 'LOT_SIZE', 'MARKET_LOT_SIZE', 'MIN_NOTIONAL'])('必需规则 %s 缺失或重复时拒绝执行报价', (filterType) => {
    const metadata = executionExchangeInfo()
    const first = metadata.symbols[0]!
    expectUnavailable(metadataWith({ filters: first.filters.filter(filter => filter.filterType !== filterType) }))
    expectUnavailable(metadataWith({ filters: [...first.filters, ...first.filters.filter(filter => filter.filterType === filterType)] }))
  })

  it.each([null, {}, [null], [{}]])('拒绝不完整的筛选规则列表 %j', (filters) => {
    expectUnavailable(metadataWith({ filters }))
  })

  it.each(['', ' ', '-1', '+1', '1e2', '.5', '1.', 'NaN', 'Infinity', '0x10', 1, null])('拒绝普通十进制字符串以外的数值 %j', (value) => {
    expectUnavailable(filterWith('PRICE_FILTER', { tickSize: value }))
    expectUnavailable(executionExchangeInfo(), { ...executionDepth(), bids: [[value, '1']] })
    expectUnavailable(executionExchangeInfo(), { ...executionDepth(), asks: [['101', value]] })
    expectUnavailable(executionExchangeInfo(), executionDepth(), { ...executionPremiumIndex(), markPrice: value })
  })

  it.each([
    ['PRICE_FILTER', { tickSize: '0' }],
    ['LOT_SIZE', { stepSize: '0.00' }],
    ['PRICE_FILTER', { minPrice: '2', maxPrice: '1' }],
    ['LOT_SIZE', { minQty: '2', maxQty: '1' }],
    ['MARKET_LOT_SIZE', { minQty: '2', maxQty: '1' }],
    ['MIN_NOTIONAL', { notional: '-1' }],
  ] as const)('规则 %s 拒绝非法范围或零步长 %j', (filterType, fields) => {
    expectUnavailable(filterWith(filterType, fields))
  })

  it.each([
    { minQty: '0', maxQty: '0.00', stepSize: '0.000' },
    { minQty: '5', maxQty: '0', stepSize: '0.000' },
    { minQty: '0', maxQty: '5', stepSize: '0' },
  ])('市价数量规则中的零值表示该额外约束不应用 %j', (fields) => {
    expect(parse(filterWith('MARKET_LOT_SIZE', fields)).rules).toMatchObject({
      marketMinQuantity: fields.minQty, marketMaxQuantity: fields.maxQty, marketQuantityStep: fields.stepSize,
    })
  })

  it('规则范围按十进制精确比较，不接受相邻大整数逆序', () => {
    expectUnavailable(filterWith('PRICE_FILTER', { minPrice: '9007199254740993', maxPrice: '9007199254740992' }))
  })

  it.each([
    { bids: [['99', '1'], ['099.00', '2']], asks: [['101', '1']] },
    { bids: [['99', '1']], asks: [['101', '1'], ['0101.0', '2']] },
  ])('同侧数值相同的价位即使字符串不同也拒绝 %j', (depth) => {
    expectUnavailable(executionExchangeInfo(), depth)
  })

  it.each([
    null, [], {}, { bids: [], asks: [['101', '1']] }, { bids: [['99', '1']], asks: [] },
    { bids: {}, asks: [['101', '1']] }, { bids: [['99']], asks: [['101', '1']] },
    { bids: [null], asks: [['101', '1']] }, { bids: [['0', '1']], asks: [['101', '1']] },
    { bids: [['99', '-1']], asks: [['101', '1']] },
    { bids: [['101', '1']], asks: [['100', '1']] },
    { bids: [['100.00', '1']], asks: [['100', '1']] },
  ])('拒绝空侧、缺失价量、零价或交叉盘口 %j', (depth) => {
    expectUnavailable(executionExchangeInfo(), depth)
  })

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1000', null])('拒绝存在但无效的盘口时间 %j', (time) => {
    expectUnavailable(executionExchangeInfo(), { ...executionDepth(), T: time })
  })

  it.each([null, [], {}, { markPrice: '100', time: 1000 }, { symbol: 'ETHUSDT', markPrice: '100', time: 1000 }])('标记价格必须对应所请求完整代码 %j', (premiumIndex) => {
    expectUnavailable(executionExchangeInfo(), executionDepth(), premiumIndex)
  })

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1000', null, undefined])('标记价格时间必须是非负安全整数 %j', (time) => {
    expectUnavailable(executionExchangeInfo(), executionDepth(), { ...executionPremiumIndex(), time })
  })

  it('标记价格不可为零', () => {
    expectUnavailable(executionExchangeInfo(), executionDepth(), { ...executionPremiumIndex(), markPrice: '0.00' })
  })
})

describe('USD-M 执行报价读取', () => {
  it('每次并行读取三个公开接口，保留消费者 signal，完成后记录观察时间且不缓存', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(observedAt)
    const consumerSignal = signal()
    const calls: { path: string; query: string; signal: AbortSignal }[] = []
    const reader = new ExecutionReader(async (path, query, requestSignal) => {
      calls.push({ path, query: query.toString(), signal: requestSignal })
      if (path.endsWith('/exchangeInfo')) return executionExchangeInfo()
      if (path.endsWith('/depth')) return executionDepth()
      return executionPremiumIndex()
    })
    const first = await reader.read({ symbol }, consumerSignal)
    const second = await reader.read({ symbol }, consumerSignal)
    const expected = [
      { path: '/fapi/v1/exchangeInfo', query: '', signal: consumerSignal },
      { path: '/fapi/v1/depth', query: 'symbol=BTCUSDT&limit=100', signal: consumerSignal },
      { path: '/fapi/v1/premiumIndex', query: 'symbol=BTCUSDT', signal: consumerSignal },
    ]
    expect(calls).toEqual([...expected, ...expected])
    expect(first).toMatchObject({ symbol, observedAt })
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
  })

  it.each(['/exchangeInfo', '/depth', '/premiumIndex'])('%s 读取失败后等待其他在途读取结束才返回失败', async (failedPath) => {
    const releases: (() => void)[] = []
    const failure = new CandleDataError('unavailable', '公开行情不可用')
    const reader = new ExecutionReader(async (path) => {
      if (path.endsWith(failedPath)) throw failure
      await new Promise<void>((resolve) => { releases.push(resolve) })
      if (path.endsWith('/exchangeInfo')) return executionExchangeInfo()
      return path.endsWith('/depth') ? executionDepth() : executionPremiumIndex()
    })
    let settled = false
    const pending = reader.read({ symbol }, signal()).catch((error: unknown) => { settled = true; return error })
    await nextEventLoop()
    try {
      expect(releases).toHaveLength(2)
      expect(settled).toBe(false)
      releases[0]!()
      await nextEventLoop()
      expect(settled).toBe(false)
    } finally { for (const release of releases) release() }
    expect(await pending).toBe(failure)
  })

  it('已经取消的消费者不发送任何公开请求', async () => {
    const readJson = vi.fn(async () => executionExchangeInfo())
    const reader = new ExecutionReader(readJson)
    const controller = new AbortController()
    const reason = new Error('读取前取消')
    controller.abort(reason)
    await expect(reader.read({ symbol }, controller.signal)).rejects.toBe(reason)
    expect(readJson).not.toHaveBeenCalled()
  })

  it('取消后不发布忽略 abort 的迟到成功报价', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const reader = new ExecutionReader(async (path) => {
      await gate
      if (path.endsWith('/exchangeInfo')) return executionExchangeInfo()
      return path.endsWith('/depth') ? executionDepth() : executionPremiumIndex()
    })
    const controller = new AbortController()
    const reason = new Error('执行报价消费者已取消')
    const pending = reader.read({ symbol }, controller.signal).catch((error: unknown) => error)
    controller.abort(reason)
    release()
    expect(await pending).toBe(reason)
  })

  it('观察时间采用所有公开读取完成后的本地时钟', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const releases: (() => void)[] = []
    const reader = new ExecutionReader(async (path) => {
      await new Promise<void>((resolve) => { releases.push(resolve) })
      if (path.endsWith('/exchangeInfo')) return executionExchangeInfo()
      return path.endsWith('/depth') ? executionDepth() : executionPremiumIndex()
    })
    const pending = reader.read({ symbol }, signal())
    try {
      expect(releases).toHaveLength(3)
      releases[0]!()
      releases[1]!()
      await nextEventLoop()
      now.mockReturnValue(2000)
    } finally { for (const release of releases) release() }
    expect((await pending).observedAt).toBe(2000)
  })
})
