---
description: "共享模拟账户、精确十进制账本与智能体模拟交易工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-host-paper-trading

> 维护入口已迁至[独立交易工程](../../../../trading-platform/packages/host/paper-trading/README.md)。此目录保留为迁移前恢复参考，当前 `trading-web` profile 已加载 `@quant-trading/dsh-plugin`；后续开发请在新工程完成。

<a id="summary"></a>
## 概述

本包提供团队共享的本地模拟账户。智能体通过原生工具或[交易网页的HTTP消费端](../market-web/README.md)查询资金、开仓、平仓与撤单；所有消费者使用同一个SQLite账本，不向币安发送真实订单。公开请求与结果由[`types.ts`](src/types.ts)定义，金额与数量使用普通十进制字符串。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制和后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

[交易应用组合](../../../apps/trading-web/cordis.patch.yml)在根上下文挂载本包服务与`/tools`插件，团队成员共享`ctx.paperTrading`。账户由用户在“模拟设置”填写名称、初始资金和结算币并创建；智能体工具不能初始化或重置账户。原生工具包括`paper_market`、`paper_candles`、`paper_account`、`paper_order`、`paper_close_position`、`paper_cancel_order`、`paper_records`、`paper_decision`和`paper_decisions`，具体参数见[工具目录](../../../docs/tool-catalog.md)。`paper_candles`支持15种周期、最多200根历史K线，并返回是否收盘及来源状态。

服务`execute(command, actor, signal)`统一处理`create-account`、`place-order`、`close-position`和`cancel-order`。每个命令显式携带`requestId`，按可信主体编号与请求编号执行幂等检查；同一编号及内容重试返回原回执，不同内容拒绝。工具从执行上下文记录智能体和调用编号，不接受模型提供的身份字段。

`snapshot(signal)`返回账户、持仓及最近历史窗口和完整累计统计。`records({kind,limit,cursor})`读取完整持久历史，每页最多200条；游标只适用于返回的类别和读取规则。HTTP端点、认证与完整示例见[模拟交易接口说明](../../../apps/trading-web/docs/模拟交易接口.md)。

`registerActorNameResolver(resolver)`允许注册一个可卸载的只读名称目录，重复注册明确拒绝；提供者通过`ctx.effect`管理卸载。`resolveActorNames(actors, signal)`按可信主体编号批量查询，未挂载目录时返回空映射。名称目录供HTTP消费者生成响应副本，不改写历史身份、SQLite、交易revision或模型工具结果；未解析的主体保留存储姓名。

`recordDecision(input, actor, signal)`通过同一串行队列写入独立决策日志，不创建委托、改变资金或修改账户快照。请求包含`requestId`、`roundId`、`symbol`、`action`、`status`、`summary`、`reasoning`和`dataAt`；摘要和理由须有非空内容，分别最多500和4000字符，数据时间为0至8640000000000000的Unix毫秒安全整数。日志按可信主体与请求编号独立幂等，同请求全部字段一致才重放；达到独立的`maxRecords`日志容量时明确拒绝新增并保留旧记录。

`executed`决策必须提供`orderId`，其他状态不得提供。服务核实委托存在且创建主体、合约和动作匹配；`hold`不接受执行状态，`cancel`只关联已经撤销的同主体委托。日志记录模型自报的动作和理由，委托创建主体及撤销状态不能证明实际撤单执行人。响应`order`每次读取账本当前状态，挂单或撤单保持`new`或`cancelled`，不会被改写为成交。

`decisions({limit,cursor,symbol,actorId,roundId})`和只读HTTP接口`GET /api/paper/decisions`返回倒序日志，按合约、主体及轮次筛选，每页1至200条。`nextCursor`锚定上一页最后一条记录的序号，读取下一页时新增日志不会造成重复；`null`表示没有更早记录。网页不提供匿名决策写入，工具从可信执行上下文记录身份。

快照的`closedTrades`供页面展示已结束持仓：同合约从首次开仓到数量归零记为一个周期，部分平仓期间不显示。数量和开平仓均价覆盖完整周期，`realizedPnl`汇总已实现盈亏，`fee`包括所有开仓与平仓费用，`netPnl`为扣费后的净盈亏。`actor`保留首笔开仓负责人，`closeActor`记录最后平仓人，`actors`保留全部参与者；多人加减同一持仓不拆分周期。周期由全量成交按实际持久顺序汇总后再裁剪到历史窗口，不新增持久化字段。原始`trades`、历史查询与模型工具保持逐笔成交语义；账户工具不返回`closedTrades`。

所有部署字段显式配置：`databasePath`、`updateIntervalMs`、`quoteMaxAgeMs`、`makerFeeRate`、`takerFeeRate`、`maxLeverage`、`maxPositions`、`maxOpenOrders`、`snapshotHistoryLimit`与`maxRecords`。相对数据库路径基于启动工作目录。交易组合采用5秒采样、15秒报价有效期、0.02%挂单与0.05%吃单模拟费率、20倍杠杆上限；这些是本地模拟模型，未读取用户币安账户等级或实际手续费。

<a id="understand-the-implementation"></a>
## 了解实现

纯记账引擎使用big.js计算余额、保证金、冻结金额、手续费和已实现盈亏。余额只记录初始资金、已实现盈亏和费用；权益另加浮动盈亏，可用金额扣除持仓保证金和委托预留。负权益如实显示并阻止新增风险，平仓和撤单仍可执行。

市价开仓与平仓从[公开报价服务](../market-binance/README.md)读取双侧盘口和标记价格，按实际价档加权成交；深度不足整笔拒绝。限价委托按价格、数量和最小名义金额规则校验，冻结所需保证金与手续费，采样穿价后成交或由调用方撤销。单合约只保留一个方向，同方向加仓要求杠杆一致，反方向开仓须先平仓。

SQLite事务同时提交完整资金状态与命令回执，多智能体写入排队执行。报价读取在事务外，提交前重新校验最新状态。决策使用独立的`paper_decisions`表和事务，不扩展资金状态或原有交易命令。数据库物理版本为2；版本1先完整验证状态与回执，再事务创建日志表和升版，旧状态及命令文本原样保留。数据库使用专用应用标识；外来、未来版本、未知表、结构损坏或无效持久化内容均拒绝加载，不自动删除或重建。服务卸载取消行情请求并等待操作收尾，历史不会静默裁剪；快照窗口通过元数据明确说明。

<a id="further-exploration"></a>
## 进一步探索

- [公开接口类型](src/types.ts)定义十进制响应和能力标记。
- [交易接口说明](../../../apps/trading-web/docs/模拟交易接口.md)说明本地HTTP认证、幂等与调用示例。
- [HTTP服务](../webserver/README.md)定义请求和路由注册。
- [服务扩展点](../../../docs/subsystems/web-server.md)记录`paperTrading`与人用页面的组合关系。

<a id="model-experience"></a>
## 模型体验

### 模拟交易工具

#### 模型可见内容

模型看到[工具目录](../../../docs/tool-catalog.md)中的公开行情、账户、委托、平仓、撤单、历史和决策日志工具，资金使用带币种的十进制文本。`paper_market`返回合约资产、最优买卖价与数量、标记价格、报价时间和完整交易规则，供下单前检查；它只读公开报价，不创建订单。交易写入返回已提交记录编号、状态及幂等回执，账户查询返回资金、持仓、未成交委托、统计与模拟能力限制。决策工具返回持久化摘要、理由、可信主体和关联委托真实状态。

#### 令牌影响

挂载`/tools`增加九个工具声明；调用参数和结果写入会话记录。公开报价只返回最优双侧价档，省略全量盘口；账户查询省略历史，完整记录通过`paper_records`按需分页读取，决策理由通过`paper_decisions`按需分页读取。

#### KV 缓存影响

工具声明随插件挂载而变化；交易结果追加到会话末尾，后台估值不会主动重写模型提示。

## 已知限制和后续工作

<a id="known-limitations-and-deferred-work"></a>

- 仅支持账户结算币一致的USDⓈ-M永续合约，不支持COIN-M、交割合约、跨币折算或双向持仓。
- 保证金采用简化共享模型，暂不结算资金费、不模拟维持保证金或强平；杠杆上限是本地规则。
- REST盘口与周期采样无法复现交易所队列、完整逐笔撮合、网络延迟和采样间穿价；限价成交模型明确标为`sampled-crossing`。
- 首版不支持止盈止损委托、账户重置、充值提现、多账户或真实交易。
- 权益曲线达到`maxRecords`采样容量后停止追加曲线点，快照标记历史不完整；账户估值与累计最大回撤继续更新，成交与资金流水不会静默删除。
- 原生工具适用于同进程DSH智能体；外部智能体使用带本地令牌的HTTP接口，其来源标识为外部API客户端。

<a id="dev-note"></a>
### 开发备注

测试分别验证精确记账、持久化与事务回滚、幂等及并发、真实Loader组合、工具会话输出和卸载释放。自动化测试使用临时数据库和可控公开报价，不向用户运行账本注入演示资金或交易。
