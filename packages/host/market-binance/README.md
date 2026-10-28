---
description: "无需API Key读取币安合约列表、K线、聚合成交、盘口采样及辅助现货、期权公开行情，保留真实单位与来源错误。"
kind: "package-reference"
---

# @deepseek-ai/dsh-host-market-binance

> 维护入口已迁至[独立交易工程](../../../../trading-platform/packages/host/market-binance/README.md)。此目录保留为迁移前恢复参考，当前 `trading-web` profile 已加载 `@quant-trading/dsh-plugin`；后续开发请在新工程完成。

<a id="summary"></a>
## 概述

此插件读取币安USDⓈ-M（U本位）和COIN-M（币本位）的合约、分类、涨跌统计与K线，并按需提供USDⓈ-M聚合成交、盘口采样、现货K线和BTC/ETH期权链。多个消费者复用成功缓存；产品失败时保留上次成功行情及错误原因。公开行情无需API Key。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制和后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用此包

在 DSH profile 补丁中挂载，所有部署字段都必须显式提供：

```yaml
- insert:
    - id: market-binance
      name: '@deepseek-ai/dsh-host-market-binance'
      config:
        usdmBaseUrl: https://fapi.binance.com
        coinmBaseUrl: https://dapi.binance.com
        markets: [usdm, coinm]
        timeoutMs: 10000
        refreshIntervalMs: 30000
        cacheTtlMs: 15000
        candleCacheTtlMs: 3000
        candleCacheMaxEntries: 64
        spotBaseUrl: https://data-api.binance.vision
        optionsBaseUrl: https://eapi.binance.com
        analyticsCacheTtlMs: 3000
        analyticsCacheMaxEntries: 64
        bookSampleIntervalMs: 5000
        bookSampleMaxEntries: 120
        bookMarketMaxEntries: 16
```

`markets`允许`usdm`、`coinm`或两者；空数组禁用全部网络读取，包括独立现货和期权。非空配置下，现货和期权只在消费者请求时读取，不使用合约产品主机。四个根地址只接受HTTP(S)主机，不接受路径、凭证、查询或片段；来源失败不隐式切换主机。`timeoutMs`与`refreshIntervalMs`是正整数毫秒，`cacheTtlMs`是非负整数毫秒；字段不提供默认值。快照缓存时长同样适用于失败刷新，避免多个消费者重复冲击不可用来源。

`candleCacheTtlMs` 是成功 K 线查询的非负缓存毫秒数，`candleCacheMaxEntries` 是缓存容量正整数；两者显式必填。K 线按完整产品、合约、周期、根数与历史截止时间缓存，失败结果不缓存；独立消费者的取消不影响其他消费者。

`analyticsCacheTtlMs`是聚合成交、现货和期权成功响应的非负缓存毫秒数，`analyticsCacheMaxEntries`是共享容量正整数；请求身份和参数参与缓存，失败结果不缓存。`bookSampleIntervalMs`、`bookSampleMaxEntries`和`bookMarketMaxEntries`分别限制同市场盘口采样间隔、每市场样本数和保留市场数，均为必填正整数。

消费者声明注入 `tradingMarket`，再调用异步 `ctx.tradingMarket.snapshot()`；完整字段由 [types.ts](src/types.ts) 定义。快照返回 `contracts`、`sources` 和最近成功的 `updatedAt`，时间均为 Unix 毫秒。合约身份由产品和完整 symbol 构成，永续、交割、不同报价资产和不同保证金资产不会按基础币种合并。

`category` 和 `labels` 分别保留上游 `underlyingType` 与 `underlyingSubType` 原文，未知类别也会返回；类别缺失时为 `null`。没有报价的合约保持 `ticker: null`，非法或缺失数字保持 `null`；涨跌排行只对非空的有限 `priceChangePercent` 排序，该字段的 `2` 表示 `2%`。

U 本位的 `volume` 是基础资产数量，`quoteVolume` 是以 `quoteAsset` 计价的成交额。币本位的 `volume` 是合约张数，`baseVolume` 是基础资产数量，`quoteVolume` 为 `null`。各字段携带 `kind` 和 `unit`，不可将不同资产数量或张数直接视为统一成交额。

消费者可调用 `ctx.tradingMarket.candles(request, signal)`，按完整产品与合约读取指定周期的价格 K 线。`CandleRequest` 包含产品、完整 `symbol`、周期、根数和可选的 `endTime`；`MarketCandles` 返回合约、来源、升序去重的开高低收与成交量，以及本次读取时间。禁用产品、未知合约与来源故障分别抛出 `CandleDataError` 的 `disabled`、`not-found`、`unavailable`，不将失败解释为空历史。取消信号传递到 HTTP 正文读取，服务卸载取消并等待全部请求。

K线可选字段`takerBuyVolume`和`takerBuyQuoteVolume`分别保存主动买入基础量与主动买入计价额，取自USDⓈ-M原始数组的零基索引9与10。非空值保留`MarketAmount`的`value`、`unit`和`kind`，分别使用基础资产和报价资产；存在的值必须有限、非负且不得超过对应`volume`或`quoteVolume`总量。旧数组缺少该字段时及COIN-M输出为`null`，浏览器也接受旧响应省略字段并归一为`null`；零值表示真实零量，不表示缺失。公开成交量差可以由这些字段计算，但不能解释为账户资金流或真实净持仓。

### 成交、盘口及辅助市场

消费者使用`aggregateTrades(request, signal)`读取一页USDⓈ-M真实聚合成交，使用`depth(request, signal)`读取最新深度和本进程保留的样本。辅助字段由[analytics-types.ts](src/analytics-types.ts)定义；成交ID与盘口更新ID使用品牌类型，时间均为Unix毫秒。聚合成交的`quantity`保留总基础币量`q`，不叠加排除RPI的`nq`；`buyerMaker=false`表示主动买入。单页最多1000条，时间查询只支持最近48小时且跨度小于1小时，完整时间范围与`fromId`互斥，编号游标为包含式。

深度保留买卖价档聚合基础币量，标准USDⓈ-M深度排除RPI订单，不能解释为逐单数量或账户持仓。服务只在消费者读取时采样，更新ID未推进时不追加；样本保留实际观察时间和可缺失的交易所时间。历史从实际采样起点开始，按容量淘汰，卸载或重启后清空，没有离线补采或持续归档。

`spotCandles(request, signal)`先用现货元数据确认完整代码，再读取真实OHLCV及主动买量，未知交易对不猜测映射，单页根数为1至1000。`optionChain(request, signal)`只支持BTC、ETH，按`expiryRank`选择第1至第5个未来到期日，保留同一期CALL/PUT执行价、单位与OI。当前OI缺项保持`null`，真实零保留为零；本服务不计算最大痛点，也不提供历史期权OI。

### 来源诊断

每个来源都包含明确产品名、`status`、`lastSuccessfulAt` 和中文 `error`。`disabled` 表示未启用，`loading` 表示首次刷新中，`ready` 表示最近刷新成功；有成功数据的来源在刷新中或失败时标为 `stale`，首次失败标为 `error`。成功刷新清除错误。即使 `contracts` 为空，也应先检查来源状态；部分或首次失败不代表市场没有合约。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>请求、缓存与生命周期</summary>

默认导出的 Cordis Service 在同一包中提供行情类型及 `tradingMarket` 服务。每次共享刷新对启用产品读取公开 `exchangeInfo` 与 `ticker/24hr`；一个产品的两个响应都通过 JSON 验证后才发布该产品数据。产品互相独立，失败时保留各自上次成功快照，消费者可以用来源状态识别旧行情。

首次读取在尚无刷新结果时触发刷新；其后读取在缓存时长内复用结果，后台也按配置周期刷新。并发读取等待同一次刷新，时间限制覆盖响应体读取。卸载会清理定时器、取消并等待在途请求，旧服务引用拒绝继续读取；定时器不会阻止进程退出。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Cordis 服务](../../../docs/cordis-tutorial/03-services.md)说明服务注入与卸载。
- [插件配置](../../../docs/cordis-tutorial/05-config.md)说明 profile 配置校验。
- [币安 USDⓈ-M 行情文档](https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Exchange-Information)说明 U 本位合约元数据。
- [币安 COIN-M 行情文档](https://developers.binance.com/docs/derivatives/coin-margined-futures/market-data/rest-api/24hr-Ticker-Price-Change-Statistics)说明币本位滚动统计。
- [币安官方USDⓈ-M K线目录](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data#klinecandlestick-data)定义公开K线与主动买入量字段。
- [binance-public-data](https://github.com/binance/binance-public-data#klines-1)说明官方公开历史文件的K线字段顺序及USD-M、COIN-M区别。
- [币安现货行情专用域名](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md)说明无需账户鉴权的现货行情读取。
- [币安期权行情](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-options/api/rest-api/market-data)定义期权元数据和当前OI。
- [免费特色指标设计](../../../apps/trading-web/docs/免费特色指标设计与计划.md)说明网页如何使用真实成交、盘口和期权输入。

<a id="dev-note"></a>
## 开发备注

行为测试覆盖外部 JSON、成交单位、独立来源状态、共享刷新、请求超时和卸载取消；真实组合测试通过正式 profile 与 Loader 加载测试补丁，用本地 HTTP 上游检查消费者快照及进程自然退出。缓存仅保存在插件内存中，卸载或重启后重新获取。`executionQuote({symbol},signal)`每次独立读取USDⓈ-M合约规则、100档盘口与标记价格，返回原始十进制文本和采集时间供模拟执行；不缓存执行报价。MARKET_LOT_SIZE的零值表示未启用附加约束。

<a id="model-experience"></a>
## 模型体验

无，因为此插件只提供行情服务，不注册模型工具，不改变模型输入或令牌用量。

#### KV 缓存影响

无；此插件不组装或发送模型请求，不改变 KV 缓存复用。

## 已知限制和后续工作

<a id="known-limitations-and-deferred-work"></a>

- USDⓈ-M与COIN-M列表不代表所有币安市场；辅助现货按完整交易对读取，期权首版仅BTC、ETH，其他交易所不在范围内。
- 当前使用REST，无WebSocket盘口重建或持久历史采集；聚合成交有48小时查询限制，盘口只有有限按需采样。来源`ready`仅表示本次响应读取成功，不保证历史连续。
- 本包不提供 API Key、账户、下单或模型工具，也不计算跨产品的统一美元成交额。
- 行情可用性受币安地区访问、速率限制及所配置公开主机影响；HTTP 错误和超时通过各自来源状态返回，不做隐式备用地址切换。
