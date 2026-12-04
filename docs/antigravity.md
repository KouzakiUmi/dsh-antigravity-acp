# Antigravity 子代理

在 DSH 的父对话中，把一个工作区内的完整任务委派给官方 Antigravity。例如：“请 Antigravity 检查这个仓库里失败的测试，定位原因并给出修复建议。”每次委派创建独立的官方会话，工具立即返回子任务名。DSH 在任务结束后把结果送回父 Agent。任务需要的上下文应写在委派指令里。

## 首次使用

1. 在 DSH 插件页启用本包的 **Antigravity ACP**（`google-one-antigravity`）组件。默认关闭。只有当 DSH 子进程服务在本机运行、整个 DSH 部署和 CLI 的个人登录环境均由你一人独占时，才在组件配置中设 `singleUser: true`。切换到 SSH 子进程服务或多人共享环境时请关闭此组件。
2. `executable` 留空时，组件会在首次需要 CLI 的操作中查找本机 `agy`。缺少时，按 Google 的发布清单下载并校验 SHA-512，再安装到当前用户目录（Windows 为 `%LOCALAPPDATA%\agy\bin\agy.exe`，macOS / Linux 为 `~/.local/bin/agy`）。已有自己管理的原版 CLI，可填写可执行文件的绝对路径。仅启用组件不会下载或启动程序。
3. 用运行 DSH 的同一系统用户在终端打开 `agy`，按 Google 提示完成登录。官方 CLI 文档也提供 `agy acp --login`。登录过期时回到官方 CLI 处理，再发起任务。插件不接收登录码、读取订阅 token 或调用私有账户接口。[官方安装指南](https://antigravity.google/docs/install?tab=cli) · [官方 ACP 登录说明](https://antigravity.google/docs/ide/extensions/acp#authentication)
4. 在具有工具权限的 DSH 父 Agent 中使用 `subagent_antigravity`。子代理在任务的工作目录运行，官方 Agent 决定工具调用和后续步骤。CLI 发起权限请求时，可在 DSH 对该操作批准一次或拒绝。CLI 已经放行或拦截的操作可能不会提示。取消任务时，请先检查已产生的改动再决定是否重做。[Google 对 ACP 权限交互的说明](https://antigravity.google/docs/ide/extensions/acp#permissions)

自动安装保留现有 PATH。如果在终端找不到 `agy`，Windows PowerShell 可运行 `& "$env:LOCALAPPDATA\agy\bin\agy.exe"`，macOS 和 Linux 可运行 `"$HOME/.local/bin/agy"`。若指定了 `executable`，请手动运行该路径。

## 通过 OAR 委派

默认的独立工具与 OAR 使用同一个 DSH 子代理提供方。要让已启用 OAR 的父 Agent 通过 `subagent_oar` 选择 Antigravity，在 OAR **工具行**的 `config.providers` 映射中增补下面的 `antigravity` 条目，保留部署中已有的所有别名。示例使用 DSH NEXT 自带的 Codex 和 Claude 别名。

```yaml
providers:
  codex: oar-codex
  claude: oar-claude
  antigravity: google-one-antigravity
```

父 Agent 在 `subagent_oar` 中选 `runtime: antigravity`，同时传入任务摘要 `description` 和完整任务 `prompt`。若只想保留 OAR 的委派入口，在本插件组件行设 `standaloneTool: false`。上述映射指向本插件注册的 `google-one-antigravity`，它固定运行原版 `agy acp`，将 CLI 的权限询问送回 DSH。仅在 OAR 提供方行填写同名的 `runtime: antigravity` 会选择 OAR 自带的另一套执行实现。[DSH OAR 委派工具](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.3/packages/experimental/tool-subagent-oar)

## 查看订阅额度

在对话中明确要求刷新 Antigravity 额度。工具 `antigravity_usage` 会向你请求一次批准，随后调用官方 `agy usage --json`。此命令需要 CLI **1.5.22 或更新版本**。旧版本会提示升级，尚未登录时请在 `agy` 中登录。工具返回本次读取到的额度分组、窗口、剩余比例和重置时间；未给出或无法识别的数值为 `null`。CLI 返回的账号标识、自由文本与完整响应不会进入工具结果。组件不在后台轮询，也不会为了查询额度发出聊天 prompt。[Google CLI 1.5.22 发布说明](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.22) · [Google 官方仓库关于手动刷新的答复](https://github.com/google-antigravity/antigravity-cli/issues/2053)

## 账户与记录

本插件仅通过官方接口运行原版 Antigravity。Google 明确允许其他 Agent 通过受支持的接口委派任务，并禁止在官方运行时之外直接使用订阅凭据、将 Antigravity 用作外部模型推理代理，以及跨用户共享个人权益。企业和 Workspace 部署还需按管理员签署或接受的适用条款使用。[Google 补充条款前言及第 6 条](https://antigravity.google/terms) · [官方 FAQ](https://antigravity.google/docs/faq)

DSH 会话可能保存委派参数、审批记录和任务结果；官方 CLI 历史及 Google 对交互数据的处理另有各自的设置。只提供完成任务所需的内容。[Google 补充条款第 3–5 条](https://antigravity.google/terms)
