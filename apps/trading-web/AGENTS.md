# 交易 Web 应用开发约定

- 本目录负责应用组合、开发入口与运行说明；遵循[仓库约定](../../AGENTS.md)。
- 沿用官方 `web` 模板与 `dsh` 启动器，应用通过 `cordis.patch.yml` 添加交易插件；不建立独立 Web 运行时。
- 注释、文档、诊断与界面文案使用中文；包名、配置字段和协议标识保留原名。
- DSH 内的行情入口属于 [`packages/client/ui-trading`](../../packages/client/ui-trading/README.md)，独立网页属于 [`packages/host/market-web`](../../packages/host/market-web/README.md)，行情采集属于 [`packages/host/market-binance`](../../packages/host/market-binance/README.md)；本目录只声明组合。
- 保留官方聊天和团队界面，行情作为独立 Web 应用直接访问，暂不启用内置 Browser 入口。模拟交易页面读取共享持久化账本，未创建账户时保留真实空状态；智能体通过原生工具获取行情和提交模拟交易，不读取网页，也不自报调用身份。接口说明见[模拟交易接口](docs/模拟交易接口.md)。
- 开发配置使用 `development.env` 声明的独立目录，运行数据不得提交到仓库。
