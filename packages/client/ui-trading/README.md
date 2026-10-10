---
description: "在 DSH 内置浏览器打开独立行情页面，同时保留智能体对话与团队功能。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-trading

<a id="summary"></a>
## 概述

此插件在侧栏底部提供“查看行情”按钮，在右侧内置浏览器打开独立行情页面，同时保留主区域的智能体对话。首次挂载继续显示官方聊天；“交易工作台”导航提供使用说明。卸载后移除入口、说明页和词典。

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

通过[交易 Web 应用](../../../apps/trading-web/README.md)初始化、链接并启动插件。已有 Web 组合也可在补丁中挂载：

```yaml
- insert:
    - id: ui-trading
      name: '@deepseek-ai/dsh-client-ui-trading'
      config:
        marketUrl: 'http://127.0.0.1:3092/'
- id: ui-sidebar-browser
  disabled: false
```

`marketUrl` 必须显式配置为不含用户凭据的 HTTP(S) 地址，且与 DSH 网页使用不同来源。错误配置会阻止插件加载；变更地址后刷新 DSH 网页。交易应用默认使用独立的本地行情端口，部署方式见应用说明。

插件需要官方插槽、布局、侧栏、语言、会话与工作区服务，以及启用的内置浏览器插件。点击按钮时复用当前会话；尚无会话时创建一个空会话，不调用模型。导航失败在按钮下方提示，可重新点击。交易文案以中文词典为准，`en` 回退使用同一份中文词典。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>插槽、属性与生命周期</summary>

Node 入口使用官方 `webserver/index-inject` 事件传递已校验的地址，浏览器入口再校验网页输入。浏览器入口使用 `ctx.slots.inject()` 等待官方插槽声明，添加说明页、侧栏导航和底部行情按钮，不主动切换默认主面板。所有注册、注入监听和词典随插件效果释放；侧栏声明单独卸载或重载时，也会取消旧入口发起的导航。

行情按钮通过派生属性接收导航回调和框架订阅。工作区导航先选择会话并返回聊天；按钮在该会话界面提交后的 React effect 中打开 Browser，避免右侧界面尚未就绪时发出命令。已有会话即使被说明页遮住，也继续复用；创建和等待界面提交期间改选页面或卸载插件会取消过期导航，稍后返回该会话也不会补开。

组件不访问 Cordis 服务；共享基础控件来自 `ui-primitives`，样式只使用本地 CSS Modules 与主题语义变量。Host 和浏览器使用独立编译配置，共享地址 schema。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [客户端架构](../../../docs/subsystems/web-client.md)说明插件加载与界面分层。
- [插槽参考](../../../docs/subsystems/slots.md)说明注册、声明等待与卸载。
- [共享控件](../ui-primitives/README.md)与[样式约定](../../../docs/web-styling.md)说明组件和主题的复用方法。

<a id="dev-note"></a>
## 开发备注

聚焦组合测试通过官方客户端启动流程加载实际插件与 Browser，检查默认聊天、欢迎页、地址传递、会话创建与复用、过期导航取消、语言回退和卸载清理。界面文案的预期输出保存在本包测试目录，修改组件时同步更新。

<a id="model-experience"></a>
## 模型体验

无，因为此插件只提供浏览器界面，不注册模型工具，不改变模型输入或令牌用量。

#### KV 缓存影响

无；此插件不组装或发送模型请求，不改变 KV 缓存复用。

## 已知限制和后续工作

<a id="known-limitations-and-deferred-work"></a>

- 本包只打开独立行情网页；数据状态、合约分类与榜单由行情网页负责，下单、交易账本和 Agent 工具不属于此入口。
- 英文界面仍显示中文交易文案，独立英文词典留待有明确需求时增加。
