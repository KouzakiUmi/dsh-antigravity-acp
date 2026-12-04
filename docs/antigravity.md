# Antigravity 子代理

在 DSH 对话中，可以让父 Agent 把一项工作交给本机的 Antigravity。例如：“请把测试失败的原因调查交给 Antigravity，告诉我是哪一个测试、如何复现，以及建议改哪一处。”官方 `agy acp` 在指定工作区执行任务，DSH 将完成结果送回发起委派的父 Agent。Antigravity 的入口在工具列表，模型选择器中的 Google 路由仍是 AI Studio 和 Vertex AI。

## 使用前提

| 需要确认 | 如何判断 |
|---|---|
| 安装包包含此组件 | 在目标 Profile 安装 `dsh-google-one@0.3.0`。重载后，Google One 设置中应出现 **Antigravity ACP** 页签，插件管理器中也可找到组件 `google-one-antigravity`。[安装说明](reference.md#安装与更新) |
| 宿主可在本机执行 | DSH 的 `subagents` 和 `subprocess` 服务已加载，子进程与工作区位于同一台机器，运行 DSH 的系统用户可访问该目录。父 Agent 还需要使用所选委派工具的权限。独立工具用宿主的 `@deepseek-ai/dsh-tool-subagent`，已有 OAR 的部署也可以走 OAR 工具入口。[已验证的宿主版本](development.md#antigravity-委派验证) |
| 个人权益由一人使用 | 仅在你独占的 DSH 部署、系统用户和 CLI 登录环境中启用。插件检查可见的调用者与父会话链，拒绝已知的访客输入及无法核实的会话来源。多人共用同一 DSH 所有者账号时，软件无法分辨实际使用者。`singleUser` 由部署者据实设置。多人共用、面向公共请求或使用 SSH 远程子进程的部署应保持组件关闭。 |
| 官方 CLI 和账号可用 | 用户使用有权访问 Antigravity 的账号，在运行 DSH 的同一系统用户下完成官方 CLI 登录。可用模型和权益取决于官方 CLI 的设置及当前账号。AI Studio 的 API key 和 Vertex AI 的 ADC 分别属于其他组件。 |

## 首次使用

1. 打开 **设置 → Google One → Antigravity ACP**。确认 DSH、操作系统用户和官方 CLI 账号由你一人独占，勾选对应声明，启用组件并保存。首次使用可以保留独立工具和空的 CLI 路径。已有原版 CLI 的用户可填写它的绝对路径。设置页和插件页编辑的是同一条 `google-one-antigravity` 组件配置。此时只完成本机配置，首次委派才需要 CLI。
2. 如果已经安装 `agy`，可直接在终端运行 `agy` 登录，再用 `agy acp --help` 确认版本支持 ACP。如果尚未安装，可先发起一次委派，插件会按需安装。收到登录提示后在终端完成登录，再重新提交任务。官方也提供供用户手动运行的 `agy acp --login`。[Google 官方安装指南](https://antigravity.google/docs/install?tab=cli) · [官方 ACP 认证说明](https://antigravity.google/docs/ide/extensions/acp#authentication)
3. 从有工具权限的父对话发起委派。下例为父 Agent 调用 `subagent_antigravity` 时的参数。`description` 用于 DSH 展示，`prompt` 是交给官方 CLI 的完整任务。把需要的文件路径、预期交付和工作范围写进 `prompt`。工具返回子任务名，任务完成后 DSH 投递结果。

```json
{
  "description": "调查测试失败原因",
  "prompt": "在当前仓库检查 tests/parser.test.ts 失败的原因。请给出复现命令、对应源码位置和最小修复建议，把结论返回给我。"
}
```

### CLI 如何发现与安装

留空 `executable` 时，插件优先查找下列用户目录。在 macOS / Linux 也查找 `/usr/local/bin` 和 `/usr/bin`，macOS 另查 `/opt/homebrew/bin`。使用其他目录或自定义 PATH 的用户可填写绝对路径。显式配置的文件缺失时会报错，以便修正该路径。

| 平台 | 默认安装位置 | 安装后在终端打开 CLI |
|---|---|---|
| Windows | `%LOCALAPPDATA%\agy\bin\agy.exe` | PowerShell 运行 `& "$env:LOCALAPPDATA\agy\bin\agy.exe"` |
| macOS / Linux | `~/.local/bin/agy` | 运行 `"$HOME/.local/bin/agy"` |

首次需要 CLI 且找不到既有安装时，插件按操作系统和 CPU 架构读取 Google 的 HTTPS 发布清单，从官方存储下载，并核对清单指定的 SHA-512。通过校验后才把原生可执行文件放到目标位置。支持 Windows、macOS、Linux 的 x64 / arm64，Linux 还区分 musl。下载需要当前用户目录可写、宿主可访问 Google 的发布服务。Unix 归档解包使用系统 `/usr/bin/tar`。安装过程保留当前 PATH。已安装或手动指定的文件只检查可访问性及原生文件格式，来源由安装者确认；版本升级由用户在官方 CLI 一侧管理。[Google CLI 发行渠道](https://github.com/google-antigravity/antigravity-cli#installation)

## 一次委派如何执行

1. DSH 子代理服务收到父任务的工作区和文本。本插件每项任务启动一个原版 `agy acp` 进程，通过标准输入输出交换 ACP v1 JSON-RPC 消息。握手使用真实的插件名 `dsh-google-one` 和包版本。
2. 插件调用 `session/new`，传入任务工作目录和空的 `mcpServers` 列表。会话创建成功后，用一次 `session/prompt` 发送任务文本。父对话历史、DSH 工具清单、模型选择和附件都不会自动传给新的会话。后续委派会创建新会话，需要延续的结论应写入下一项任务。
3. Antigravity 根据自己的配置选择模型、调用工具、读写工作区并决定何时结束。插件收集官方 Agent 返回的答复文本和结束原因。父 Agent 收到结果或失败说明。当前实现不把 CLI 思考、工具事件及诊断日志作为实时进度转发。[Google ACP 接口](https://antigravity.google/docs/ide/extensions/acp)

### 权限、取消与失败

当官方 CLI 对当前会话发出 `session/request_permission`，插件把操作标题及 CLI 提供的参数交给 DSH 审批，只接受对当前操作的**一次批准**。没有可用审批服务、操作描述无法完整展示，或用户拒绝或超时，都会拒绝或取消该请求。CLI 自身已允许的操作可能直接执行，已拦截的操作也可能无需弹窗。对文件和终端的实际访问取决于运行 CLI 的系统用户及其官方权限设置；DSH 工作目录本身不构成操作系统沙箱。[Google ACP 权限说明](https://antigravity.google/docs/ide/extensions/acp#permissions)

每个组件实例同时接受一项委派。正在运行时，新任务会收到忙碌提示。取消时插件向已创建的会话发送 `session/cancel` 并回收受管进程。断线、取消或超时前已经发生的文件修改仍可能存在。遇到“无法确认退出”，先检查工作区和残留 CLI 进程，确认后再重启组件。插件不会自动重放该任务。

## 通过官方 OAR 工具委派

已有 `subagent_oar` 的父 Agent 可以复用同一个子代理提供方。在官方 **OAR 工具组件**（`@deepseek-ai/dsh-experimental-tool-subagent-oar`）的 `config.providers` 映射中增补下方的 `antigravity` 条目。保留部署中已有别名，以下两项 Codex、Claude 为 DSH NEXT 的示例配置。

```yaml
providers:
  codex: oar-codex
  claude: oar-claude
  antigravity: google-one-antigravity
```

调用 `subagent_oar` 时使用 `runtime: antigravity`，并传入与独立工具相同的 `description`、`prompt`。只想展示 OAR 委派入口时，在 **Antigravity ACP 组件**里设置 `standaloneTool: false`。手动额度工具仍可用。请注意配置位置，另一个包 `@deepseek-ai/dsh-experimental-subagent-oar` 是 OAR 自带的执行提供方，直接在其提供方配置里选择 Antigravity 会走该包自己的运行时。[DSH 官方 OAR 工具实现](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.3/packages/experimental/tool-subagent-oar)

## 只读查询订阅额度

在父对话中明确要求“刷新我的 Antigravity 订阅额度”。`antigravity_usage` 会请求一次 DSH 用户批准。获批后，插件先用 `agy --version` 核对版本，再调用 **`agy usage --json`**。该子命令从 CLI **1.5.22** 起可用，查询无需打开聊天。旧 CLI 会收到升级提示。额度只按用户请求刷新，后台没有定时查询。[Google CLI 1.5.22 发布说明](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.22) · [Google 官方仓库的手动刷新说明](https://github.com/google-antigravity/antigravity-cli/issues/2053)

返回值 `buckets` 列出每组额度的时间窗口、剩余比例 `remainingFraction`（0 至 1）及重置时间 `resetAt`（UTC）。数值 `0` 表示已用尽，`null` 表示未得到可用数据。组件只在内存中解析本次报告，丢弃账号标识、原始响应和自由文本。显示出的额度摘要可能随 DSH 对话保存。CLI 报告未认证时，请在终端运行官方 `agy` 登录。普通查询失败也会建议检查登录，故障本身不足以判断账号被停用。

## 合规依据与旧版差异

下表按 **2026-12-05** 核对的 Google Antigravity 补充条款第 6 条及官方 FAQ 编写。第 6 条明确允许通过受支持接口运行未经修改的 Antigravity，包括用 ACP 接入第三方界面、由其他 Agent 将其作为工具或子代理调用。本实现使用其中的任务委派方式。实际部署还要满足个人权益归属和适用账号条款。[Google 补充条款 §6](https://antigravity.google/terms) · [Google 官方 FAQ](https://antigravity.google/docs/faq)

| 条款关注什么 | 本插件的实现与部署边界 |
|---|---|
| §6(a) 禁止在官方运行时之外直接使用 Antigravity 订阅权益或凭据 | 用户在终端向 Google 官方 CLI 登录。插件不发起登录，不接收授权码，也不读写、导入或换发订阅 token。查询额度同样由官方 CLI 使用自己的登录态完成。 |
| §6(b) 禁止修改或绕过官方运行时，以及将其作为外部 Agent 循环或推理后端的原始模型代理 | 父 Agent 只委派完整任务。模型决策、工具循环及结束判断留在官方 CLI。DSH 模型选择器中的直接生成使用 AI Studio 的 API key 或 Vertex AI 的项目身份。 |
| §6(c) 禁止跨用户共享、汇集或转售个人权益 | 仅支持个人独占的本机部署，组件默认关闭，启用需显式确认 `singleUser`。若要让多位实际使用者接入，请选择具有相应组织授权的服务。 |

**旧版为何不能整段恢复。** 删除前的 `d639e1c` 同时包含 ACP 会话、订阅凭据处理、持凭据访问私有额度接口，以及独立的 OAuth 生成反代。ACP 协议本身属于 Google 公开支持的接口。按现行 §6(a) 和 §6(b)，第三方持订阅凭据调用私有服务、或将订阅用作外部推理后端的路径触及明文限制。旧版没有因运行过原版进程而自动获得这些用途的许可。这里评估的是历史代码路径与**现行**条款的对应关系；过去某次实际使用的裁定取决于当时条款与事实。[旧版额度实现](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c/src/runtime/quota.ts#L518-L526) · [旧版代理实现](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c/src/proxy/adapter.ts#L93) · [Google 补充条款](https://antigravity.google/terms)

### 任务数据与组织账号

父 Agent 可以把任务结果用于后续对话。DSH 可能保存委派指令、审批展示的参数及任务结果；官方 CLI 的本地历史由它自己的设置管理。Google 说明可能记录交互、相关元数据和反馈，员工或承包商可能审阅交互，一些用于产品改进的处理可在设置中调整。用户负责决定允许 Agent 访问哪些数据、操作哪些系统及如何监督结果。委派时只传完成任务必需、且有权交给相应服务的数据。[Google 补充条款 §§3–5](https://antigravity.google/terms)

通过 Gemini for business、Google Cloud Platform 或 Google Workspace 使用服务时，适用管理员接受或签署的相应条款；Marketplace 有单独约定。个人部署的 `singleUser` 开关不能替组织确认合同或数据授权。[Google 补充条款前言及 §9](https://antigravity.google/terms)

## 排查与验证范围

| 现象 | 处理 |
|---|---|
| 设置中只有 AI Studio 和 Vertex AI 两个页签 | 在目标 DSH Profile 安装含 **Antigravity ACP** 页签的 `0.3.0` 或更新版，再重载 Desktop。 |
| 页签可见，但不能保存 | 查看页内状态。只读会话需要由有组件管理权限的所有者修改。宿主缺少管理服务时，使用 DSH 原生插件页查看组件。 |
| 在另一窗口改过 ACP 设置 | 刷新组件状态，对照宿主当前值和本页草稿再保存。修改已启用的组件可能重载它；停用会取消正在运行的委派。 |
| 插件页无 Antigravity ACP，或父 Agent 看不到工具 | 核对所装包是否包含组件、组件是否启用、是否设置 `singleUser: true`、父 Agent 是否获准使用该工具。仅使用 OAR 时核对工具行映射。 |
| 终端找不到 `agy`，或显式路径报错 | 使用上表的安装绝对路径打开 CLI，或将自己安装的原版 CLI 绝对路径填入 `executable`。首次下载失败时检查 Google 发布服务可达性及目录写权限。 |
| ACP 提示需要登录 | 以运行 DSH 的同一系统用户在终端打开 `agy` 并完成登录，再发起新的任务。无需在 DSH 中配置 Antigravity 凭据。 |
| 可以委派，但查询额度提示版本太旧 | 核对 DSH 实际使用的 `agy --version`，将该 CLI 升级到 1.5.22 或更新版本，再手动刷新。 |
| 一项任务取消或断开 | 检查实际文件改动与子进程状态，再决定是否发起新任务。 |

已验证 DSH NEXT 2.0.25-next 中独立工具和 OAR 的任务投递，以及 Windows 空白用户目录的官方 CLI 安装、复用、ACP 未登录响应和额度认证错误。真实账号生成、个人余额和桌面审批交互仍待验收。具体版本、隔离条件和回归入口见[开发验证记录](development.md#antigravity-委派验证)。
