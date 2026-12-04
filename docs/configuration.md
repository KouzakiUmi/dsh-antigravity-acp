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
| `aistudioEnabled` | `false` | 保存即注册或注销 `aistudio` 模型路由。设置页显示的「已注册」来自宿主注册表。模型发现另行使用该 key 请求 `GET /v1beta/models`，过滤支持 `generateContent` 的聊天模型。 |
| `aistudioCredentialRef` | `AISTUDIO_API_KEY` | 供宿主查找 Gemini API key 的引用名。更改名称先保存，随后才能向新引用写 key。「保存 key」立即写入宿主凭据存储，成功后清空输入并重新读取掩码和目录。只读凭据由其宿主管理。模型请求通过 `x-goog-api-key` 头传递实际 key。 |
| `vertexEnabled` | `false` | 标准 Vertex AI 独立路由开关（保存即注册 / 注销 `vertex-ai` 路由）。 |
| `vertexProject` | 空 | Google Cloud 项目 ID 或编号。留空按顺序读取 DSH Host 环境变量 `GOOGLE_CLOUD_PROJECT`、`VERTEXAI_PROJECT`。项目需启用 Vertex AI API，ADC 身份需有预测权限。生成请求带 `x-goog-user-project` 头标明项目。 |
| `vertexLocation` | 空 | 生成位置：`global`、`us`、`eu` 或如 `us-central1`。留空按顺序读取 `GOOGLE_CLOUD_LOCATION`、`VERTEXAI_LOCATION`，均为空才使用 `global`。已有显式配置优先。模型目录按所选位置裁剪：`global` 提供全部，`us` / `eu` 提供 Flash 线加 Gemini 4，单个区域只提供 2.5 线；已有配置中的模型 ID 不会因刷新被删除。 |
| `vertexModels` | `[]` | 已保存的 Gemini 发布商模型 ID。设置页通过「拉取模型」从 Google 发布商目录补充草稿，不再提供手填框；已有条目保留。保存后，默认只有 Gemini 4 文本对话型号进入选择器；其他对话型号可在列表手动启用。选择器仍使用原始 Google ID；`modelOverrides` 继续使用 `vertex-ai-` 前缀，与 `aistudio-` 的配置键隔离。 |
| `vertexAuthMode` | 自动检测 | 取值 `auto`、`service-account`、`environment`、`gcloud`。旧配置没有此字段且已有服务账号路径时，沿用 `service-account`。见[四种来源](#vertex-ai-凭据来源)。 |
| `vertexServiceAccountKey` | 空 | `service-account` 模式使用的 JSON 文件绝对路径。仅在选中此方式时显示，切换来源后保留路径供以后选回。Windows 支持盘符绝对路径及 `%APPDATA%` 展开。设置保存路径，密钥文件在 DSH Host 上读取。 |

示例（不包含 API key、代理密码或账号材料）：

```json
{
  "aistudioEnabled": true,
  "aistudioCredentialRef": "AISTUDIO_API_KEY",
  "vertexEnabled": true,
  "vertexProject": "my-gcp-project",
  "vertexLocation": "global",
  "vertexAuthMode": "auto",
  "proxyUrl": "http://127.0.0.1:7890"
}
```

### Colab 工具组件

在 DSH「插件」页启用 `google-one-colab`（默认关闭），在该组件行的普通配置编辑器中设置以下字段。使用已由同一系统用户配置 ADC 的 Google Colab CLI 0.8.0。

| 字段 | 默认值 | 用途 |
|---|---|---|
| `executable` | 空 | 留空会在 Host 的 PATH 中查找已安装的 CLI。也可填写可执行文件的绝对路径。 |
| `session` | 空 | 留空可列出命名会话和查询 Compute Units。把选中的精确名称填入此字段并保存后，可查看状态、执行代码、传输文件并管理该运行时。创建时在这里填写要分配的新名称。 |
| `executionTimeoutSeconds` | `120` | 每次代码执行的本地最长等待秒数，范围 15–43,200。 |
| `idleTimeoutSeconds` | `90` | 执行时等待下一条内核消息的最长秒数，范围 1–43,200。传给 CLI 的数值不超过本地最长等待。 |

一次性审批会说明运行时名称、操作及其影响。停用组件后若要释放 VM，请在官方 CLI 检查并主动停止。选取会话、运行工作区脚本、下载产物及释放 VM 的示例见 [Colab 工具使用说明](colab.md)。

### Antigravity 子代理

打开 **设置 → Google One → Antigravity ACP**，查看当前组件状态、确认独占使用、选择委派工具及官方 CLI 路径，然后保存 ACP 设置。这些值对应插件页的 `google-one-antigravity` 组件。AI Studio 和 Vertex AI 的设置可各自继续编辑。组件注册后，父 Agent 可调用 `antigravity_usage`，由用户逐次批准官方 `agy usage --json` 查询当前订阅额度。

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
| `GOOGLE_APPLICATION_CREDENTIALS` | `environment` 模式的指定文件，也参与 `auto` 模式的查找。变量须在 DSH Host 进程的环境中生效。 |
| `CLOUDSDK_CONFIG` | gcloud 配置目录覆盖，用于定位 `application_default_credentials.json`；未设置时按平台取 `%APPDATA%\gcloud`（Windows）或 `~/.config/gcloud`。 |
| `GOOGLE_CLOUD_PROJECT` / `VERTEXAI_PROJECT` | `vertexProject` 留空时的项目来源，前者优先。 |
| `GOOGLE_CLOUD_LOCATION` / `VERTEXAI_LOCATION` | `vertexLocation` 留空时的区域来源，前者优先；都为空用 `global`。 |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 与小写形式 | `proxyUrl` 未设置时的 Host 代理来源；实际选择与注入见 [`proxy-env.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/runtime/proxy-env.ts)。 |
| `NO_PROXY` 与小写形式 | Host 代理绕过来源；本机 loopback 始终加入。 |
| `DSH_HOME` | 模型目录缓存所在宿主目录。 |

<a id="路径选择顺序"></a>

### Vertex AI 凭据来源

选择与运行 DSH Host 的系统用户相符的方式。保存后，Vertex AI 页显示生效项目、区域与候选来源。「检查凭据」显式尝试取得访问令牌。界面只返回来源、目标和结果，后续「拉取模型」才访问发布商目录。[鉴权实现](../src/vertex/adc.ts) · [Google Vertex AI 身份验证指南](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth)

| 界面选项 | `vertexAuthMode` | Host 如何取得凭据 |
|---|---|---|
| 自动检测 | `auto` | 优先使用宿主的 `GOOGLE_APPLICATION_CREDENTIALS`，未指定时查找 gcloud 默认 ADC 文件。默认文件缺席时调用 gcloud。已选文件无法读取、内容无效或换发失败时报告错误；支持的联合身份或服务账号模拟类型可委托给 gcloud。 |
| 服务账号 JSON 文件 | `service-account` | 仅读取 `vertexServiceAccountKey` 指向的 `service_account` JSON。在 Host 内签名、换取访问令牌。文件路径、内容或密钥不可用时报告该来源的错误。 |
| 宿主 GOOGLE_APPLICATION_CREDENTIALS | `environment` | 使用同名环境变量指向的文件。`authorized_user` 和 `service_account` 可直接换发令牌。需 gcloud 处理的联合身份类型仍沿用同一文件。环境变量缺失或指定文件损坏时，需修复该来源。 |
| gcloud ADC | `gcloud` | 由同一系统用户预先配置 gcloud 的应用默认凭据。Host 调用 `gcloud auth application-default print-access-token`，子进程清除 `GOOGLE_APPLICATION_CREDENTIALS` 环境覆盖。 |

未设置 `vertexAuthMode` 的旧 Profile 若已有 `vertexServiceAccountKey`，读取时推断为 `service-account`，其余推断为 `auto`。显式选择的模式始终优先，切回先前方式可继续使用保留的路径。Windows 用户更改系统环境变量后，请完全退出 DSH 并从已继承新环境的进程重新启动。

Host 直接使用 `authorized_user` 或 `service_account` JSON 换取令牌时，`token_uri` 须省略或精确为 `https://oauth2.googleapis.com/token`。其他主机、HTTP 地址、额外路径或参数都会被拒绝，换发请求也拒绝重定向。显式 gcloud 模式遵循本机官方 CLI 的配置，应使用由可信 Google Cloud 管理员提供的凭据。[Google OAuth 令牌交换说明](https://developers.google.com/identity/protocols/oauth2/web-server#offline)

**代理：** 非空 `proxyUrl` 使用显式代理；留空按 Host 环境选择。清空字段不是“强制直连”，显式代理失败也不会静默直连。[代理行为与诊断](reference.md#出网代理)

## 设置页可以做什么

插件设置跟随 DSH 的「语言」设置：选择中文时显示简体中文，其他语言使用英文。切换语言不修改插件配置，也不清空草稿。自定义 DSH Client 组合须包含 `@deepseek-ai/dsh-client-locale` 才会加载该界面。

Google One 设置页有 AI Studio 和 Vertex AI 两个页签，「共享网络设置」位于两页下方。AI Studio 直接显示读取到的目录，修改启用项或参数才需保存。Vertex AI 将新发现的候选合并到草稿，勾选后点顶部「保存」。未保存的凭据、项目、区域或代理变更会暂停受影响的目录或检查操作，保存后才能使用新的连接配置。

两张模型表均支持搜索、启用与隐藏筛选。启用项排在前面，默认启用 Gemini 4 聊天型号，目录中仍提供的旧型号可自行开启。完整 ID、显示名与请求参数可在模型详情中查看或编辑。

AI Studio 与 Vertex AI 在模型行的「参数」中显示实际映射模型的 Google GenerateContent 兼容性，文本输入和工具调用，以及已知的上游上下文和输出上限。可设置本地上下文预算、默认输出上限、最多 5 条停止序列，以及当前型号开放的思考深度或温度。保存沿用页面顶部的「保存」；「恢复参数默认」不更改名称、显示开关或模型映射。单次会话请求传入的输出、思考、温度或停止序列优先于对应默认值。

模型改动合并成一份 `modelOverrides` 保存；清空显示名或映射等于移除该字段。已保存但当前目录缺失的聊天模型仍会标注「不在目录」，可搜索或编辑。AI Studio 的键带 `aistudio-` 前缀、Vertex AI 带 `vertex-ai-` 前缀，各自只在对应页出现。Antigravity 家族的「即将下线」来自[官方下线记录](../src/adapter/model-retirement.ts)，与一般「旧版」分开。已过下线日的家族从列表移出，残留键随保存清理，可先撤销；未编辑的其他键保留。

有修改时，顶部保存栏显示待保存数量、撤销操作与冲突。已保存的路由开关决定是否注册，草稿开关显示「待保存启用」或「待保存关闭」。点击「查看 AI Studio 用量」或「查看 Vertex AI 用量与配额」才加载对应面板，收起或离开页签后停止该面板的定时读取。

不提供账户切换、删除目录条目或付费开关：停用只是不列入选择器，已知模型的显示名、上下文容量与路由仍保留。思考强度由 DSH 会话菜单选择，不在此维护第二份独立档位配置。只读 Profile 禁止修改；外部刷新不会覆盖未保存草稿，保存失败保留输入。
