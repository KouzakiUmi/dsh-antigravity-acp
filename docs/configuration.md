# 配置与环境变量

[返回主页](../README.md) · [使用与排障](reference.md) · [开发与验证](development.md)

主设置以 [`src/settings.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/settings.ts) 的 Config 为准。[下方配置清单](#配置清单)的字段位于 `google-one` 插件配置根级，全部是即时（volatile）字段：保存即生效，不需要重载宿主。`proxyBypass` 不提供界面控制项。[Colab](#colab-工具组件)和 [Antigravity](#antigravity-子代理) 各自从组件行读取普通配置。

0.1.0 起旧 ACP 模型路由与 OAuth 代理模式已移除，随之删除的配置字段有 `acpEnabled` / `proxyMode` / `autoWarmup` / `binaryPath` / `autoDownload` / `acpVersion` / `extraArgs` / `agyCliPath` / 各段超时与字节预算 / `maxConcurrentSessions` / `queueTimeoutMs` / `reuseSessions` / `resumeSessions` / `keepProcessAfterCancel` / `cancelGraceMs` / `idleRecycleMs` / `orchestrator` / `features` / `cliQuotaEnabled`。这些键留在旧配置里会被忽略，不再出现在设置页。

## 迁移旧组件 ID 与包名

旧版 `dsh-bundle-antigravity-host` 的覆盖项仍使用旧包名时，DSH 会因 `name mismatch` 跳过。先确认目标 Profile 安装的新包为 `dsh-google-one`，并停用旧包，避免两个包同时注册服务。0.1.3 及更早的组件 ID 迁移为 `google-one`、`google-one-aistudio`、`google-one-vertex`、`google-one-colab`。升级后首次启动前，对目标 Profile 的补丁执行下面的脚本；它会保留项目、凭据路径、模型配置和禁用状态，不修改凭据文件。未识别的历史组件（如 `dsh-google-one-colab`）不猜测；如仍需要，请在插件管理页重新配置。新旧覆盖项同时存在时，脚本会停止，不覆盖任一份。

```console
node <目标Profile>/node_modules/dsh-google-one/scripts/migrate-profile.mjs "<目标Profile>/cordis.patch.yml"
```

默认只预览。核对目标后，关闭 DSH 再加 `--write` 执行；工具会保留一份旁路备份，再重新打开 DSH 生效。若无旧覆盖项，不会改写文件。

## 配置清单

| 字段 | 默认值 | 作用与限制 |
|---|---|---|
| `modelOverrides` | `{}` | 按模型 ID 设置：`enabled` 决定是否出现在选择器，不填则使用所在路由的默认规则；`effort` 是默认思考档位，`name` 覆盖显示名，`target` 指定上游模型 ID；`contextWindow` / `maxTokens` / `temperature` / `stop` / `reasoningEffort` 是标准 Gemini 请求的逐模型默认值。`reasoningEffort` 按映射型号发送：2.5 线映射为整数 `thinkingBudget`，3.x 及以后发送 `thinkingLevel`，未设置时不带思考字段。只作用于目录已有条目。AI Studio 与 Vertex AI 默认只开 Gemini 4 系，其余默认关可显式设为 `true`；已过官方下线日的 Antigravity 家族从设置列表移除，残留键随保存清理。 |
| `proxyUrl` | 未设置 | 显式出网代理；留空继承 Host 代理环境，Host 也未配置才直连。AI Studio 与 Vertex AI 两条 HTTP 路由出网都使用它。支持 HTTP / HTTPS CONNECT 与 SOCKS5（`socks5h` 等价 `socks5`），不支持 SOCKS4。 |
| `proxyBypass` | 未设置 | 兼容既有配置的逗号分隔排除列表，支持域名匹配，不支持 CIDR；始终合并 localhost、127.0.0.1、::1。设置页不提供此控制项。 |
| `aistudioEnabled` | `false` | AI Studio 独立 provider 开关（保存即注册 / 注销 `aistudio` 路由）。开启后用 Gemini API key 直连 `generativelanguage.googleapis.com/v1beta`。模型目录实时发现（`GET /v1beta/models`，过滤支持 `generateContent` 的文本模型并排除音乐 / TTS / 图像 / 视频等非聊天模态），目录键带 `aistudio-` 前缀；默认仅 Gemini 4 系开启、其余默认关可显式启用，模型表启用项置顶。key 未配置时即使开关打开也不注册可用模型（报 AUTH 可读态）。支持文本流式、工具调用、多轮 history、思考块；图片 / 视频未接入。 |
| `aistudioCredentialRef` | `AISTUDIO_API_KEY` | AI Studio API key 的凭据引用名（POSIX 环境变量名）。设置只存引用名，真实值经宿主 `credentials` 接缝按操作解析（`ctx.credentials.resolve`），不进设置明文 / 日志 / 客户端响应；鉴权用 `x-goog-api-key` 请求头，key 不进 URL。需宿主装载凭据 provider（如 `dsh-credentials-local`）并把 key 存为该引用名对应的凭据。引用名变化即刷新目录。设置页「AI Studio」Tab 提供手动 key 输入（密码框 + 「保存 key」），经 `agyAistudio.setKey` 写入宿主 credentials（只写不回显），状态只显示掩码预览。 |
| `vertexEnabled` | `false` | 标准 Vertex AI 独立路由开关（保存即注册 / 注销 `vertex-ai` 路由）。 |
| `vertexProject` | 空 | Google Cloud 项目 ID 或编号。留空按顺序读取 DSH Host 环境变量 `GOOGLE_CLOUD_PROJECT`、`VERTEXAI_PROJECT`。项目需启用 Vertex AI API，ADC 身份需有预测权限。生成请求带 `x-goog-user-project` 头标明项目。 |
| `vertexLocation` | 空 | 生成位置：`global`、`us`、`eu` 或如 `us-central1`。留空按顺序读取 `GOOGLE_CLOUD_LOCATION`、`VERTEXAI_LOCATION`，均为空才使用 `global`。已有显式配置优先。模型目录按所选位置裁剪：`global` 提供全部，`us` / `eu` 提供 Flash 线加 Gemini 4，单个区域只提供 2.5 线；已有配置中的模型 ID 不会因刷新被删除。 |
| `vertexModels` | `[]` | 已保存的 Gemini 发布商模型 ID。设置页通过「拉取模型」从 Google 发布商目录补充草稿，不再提供手填框；已有条目保留。保存后，默认只有 Gemini 4 文本对话型号进入选择器；其他对话型号可在列表手动启用。选择器仍使用原始 Google ID；`modelOverrides` 继续使用 `vertex-ai-` 前缀，与 `aistudio-` 的配置键隔离。 |
| `vertexServiceAccountKey` | 空 | Vertex AI 服务账号密钥文件路径（JSON）。留空走 ADC 查找链；填写后只使用该密钥文件，不静默退回 ADC 或 gcloud——用户指定了身份来源，换回别的身份会拿到难以排查的权限错误。Windows 可粘贴本机盘符绝对路径（允许外层引号、空格和中文），也可用 `%APPDATA%` 等环境变量。路径只存字符串，密钥内容不进设置 / 日志；文件不可解析或换发失败时报 AUTH 可读错误。 |

示例（不包含 API key、代理密码或账号材料）：

```json
{
  "aistudioEnabled": true,
  "aistudioCredentialRef": "AISTUDIO_API_KEY",
  "vertexEnabled": true,
  "vertexProject": "my-gcp-project",
  "vertexLocation": "global",
  "proxyUrl": "http://127.0.0.1:7890"
}
```

### Colab 工具组件

在 DSH「插件」页找到同一个包下的 `google-one-colab`，按需启用（默认关闭）。两个字段在该组件行的普通配置编辑器里修改，不在 Antigravity 设置页：

| 字段 | 默认值 | 用途 |
|---|---|---|
| `executable` | 空 | 已安装的 Google Colab CLI 0.8.0 的绝对路径。 |
| `session` | 空 | 一个现有 CLI 会话的精确名称。留空时仅查询 Compute Units。 |

详见 [Colab 工具使用说明](colab.md)。

### Antigravity 子代理

在 DSH「插件」页启用 Antigravity 子代理。任务从父 Agent 的工具入口发起；`aistudioEnabled`、`vertexEnabled` 和旧版 `acpEnabled` 均不控制这个组件。组件注册后，`antigravity_usage` 可通过用户逐次批准的 `agy usage --json` 查询当前订阅额度。

| 组件字段 | 默认值 | 用途 |
|---|---|---|
| `singleUser` | `false` | 确认子进程运行在本机，且 DSH 与官方 CLI 登录环境都由一人独占后设为 `true`。组件启用且此项为真才注册提供方。 |
| `executable` | 空 | 填写现有原版 `agy` 的绝对路径。留空将按需查找，缺失时按官方清单下载安装。指定路径不存在时提示修正。 |
| `standaloneTool` | `true` | 暴露独立工具 `subagent_antigravity`。设为 `false` 可只通过 OAR 委派任务，仍能手动查额度。 |

已有 OAR 的部署可以在工具的 `config.providers` 中将 `antigravity` 映射到 `google-one-antigravity`。用户在终端自行运行官方 `agy` 完成登录；组件配置没有订阅 token、账户池或 OAuth 设置。[首次安装与登录](antigravity.md#首次使用) · [OAR 配置示例](antigravity.md#通过官方-oar-工具委派)

## 环境变量

环境指 **运行插件的 Host 实际继承的变量**，不是任意终端当前的变量。只检查存在性和继承情况，不在反馈或日志里贴出敏感值。

| 变量 | 用途 |
|---|---|
| `GOOGLE_APPLICATION_CREDENTIALS` | ADC 凭据文件路径；`vertexServiceAccountKey` 留空时的第一顺位来源。 |
| `CLOUDSDK_CONFIG` | gcloud 配置目录覆盖，用于定位 `application_default_credentials.json`；未设置时按平台取 `%APPDATA%\gcloud`（Windows）或 `~/.config/gcloud`。 |
| `GOOGLE_CLOUD_PROJECT` / `VERTEXAI_PROJECT` | `vertexProject` 留空时的项目来源，前者优先。 |
| `GOOGLE_CLOUD_LOCATION` / `VERTEXAI_LOCATION` | `vertexLocation` 留空时的区域来源，前者优先；都为空用 `global`。 |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 与小写形式 | `proxyUrl` 未设置时的 Host 代理来源；实际选择与注入见 [`proxy-env.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/runtime/proxy-env.ts)。 |
| `NO_PROXY` 与小写形式 | Host 代理绕过来源；本机 loopback 始终加入。 |
| `DSH_HOME` | 模型目录缓存所在宿主目录。 |

### 路径选择顺序

**Vertex 凭据：** `vertexServiceAccountKey` → `GOOGLE_APPLICATION_CREDENTIALS` → gcloud 默认 `application_default_credentials.json` → `gcloud auth application-default print-access-token`。凭据文件支持 `authorized_user`（换 refresh token）与 `service_account`（签 JWT 换断言）两种类型；token 只留在内存，不进日志。显式设置字段只接受 `service_account` JSON。设置字段或 `GOOGLE_APPLICATION_CREDENTIALS` 指定的文件不可用时直接报告该来源，不切换到默认用户 ADC；部分联合身份凭据由 gcloud 使用同一路径读取。Windows 修改用户级环境变量后，须完全退出并从已继承新环境的进程重启 DSH；已有宿主不会自动读到新变量。也可直接填宿主路径，例如 `%APPDATA%\gcloud\vertex-runner-credentials\vertex-runner.json`。

**代理：** 非空 `proxyUrl` 使用显式代理；留空按 Host 环境选择。清空字段不是“强制直连”，显式代理失败也不会静默直连。[代理行为与诊断](reference.md#出网代理)

## 设置页可以做什么

插件设置跟随 DSH 的「语言」设置：选择中文时显示简体中文，其他语言使用英文。切换语言不修改插件配置，也不清空草稿。自定义 DSH Client 组合须包含 `@deepseek-ai/dsh-client-locale` 才会加载该界面。

页面分为「AI Studio / Vertex AI」两页。AI Studio 与 Vertex AI 各有专属页（开关、凭据引用或项目 / 区域、专属模型表）；Vertex AI 页底部放「网络与 CLI」分组（两条 HTTP 路由共用的 `proxyUrl` / `proxyBypass`）。两条路由的模型表都支持搜索与启停筛选，完整 ID、输入能力、显示名与上游映射在单条详情中编辑。

三张模型列表（模型页、AI Studio 页、Vertex AI 页）都将**启用项放在前面**，显示整理后的型号和单独的模型 ID。Gemini 1–3.x 等旧版默认关闭；AI Studio 与 Vertex AI 默认只开 Gemini 4。可手动启用仍在目录里的旧版。图片生成、语音、音乐、视频和向量嵌入等专用型号不出现在聊天列表。

AI Studio 与 Vertex AI 在模型行的「参数」中显示实际映射模型的 Google GenerateContent 兼容性，文本输入和工具调用，以及已知的上游上下文和输出上限。可设置本地上下文预算、默认输出上限、最多 5 条停止序列，以及当前型号开放的思考深度或温度。保存沿用页面顶部的「保存」；「恢复参数默认」不更改名称、显示开关或模型映射。单次会话请求传入的输出、思考、温度或停止序列优先于对应默认值。

模型改动合并成一份 `modelOverrides` 保存；清空显示名或映射等于移除该字段。已保存但当前目录缺失的聊天模型仍会标注「不在目录」，可搜索或编辑。AI Studio 的键带 `aistudio-` 前缀、Vertex AI 带 `vertex-ai-` 前缀，各自只在对应页出现。Antigravity 家族的「即将下线」来自[官方下线记录](../src/adapter/model-retirement.ts)，与一般「旧版」分开。已过下线日的家族从列表移出，残留键随保存清理，可先撤销；未编辑的其他键保留。

无修改且无状态消息时不显示保存操作区；编辑后出现与其它面板同款的细常驻操作面板，提供保存、未保存计数、撤销与刷新，冲突和结果也在此显示。修改出网代理后先保存，再连接或拉取模型。

不提供账户切换、删除目录条目或付费开关：停用只是不列入选择器，已知模型的显示名、上下文容量与路由仍保留。思考强度由 DSH 会话菜单选择，不在此维护第二份独立档位配置。只读 Profile 禁止修改；外部刷新不会覆盖未保存草稿，保存失败保留输入。
