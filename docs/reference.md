# 使用与技术参考

[返回主页](../README.md) · [配置](configuration.md) · [更新记录](changelog.md) · [开发与验证](development.md)

本文对应当前工作树。类型与测试的开发基准是 DSH Core `0.2.3-alpha.3`、Cordis `4.2.0-alpha.2`（DSH NEXT 2.0.25-next 内置）；运行期 peer 接受 `0.2.2-rc.1 / rc.2`、`0.2.2-rc.5` 起的 `0.2.2` 发布线与 `0.2.3-alpha.3` 起的 `0.2.3` 预发布线（`rc.3 / rc.4`、`0.2.3-alpha.2` 及更早、下一补丁预发布除外）。

本包提供 AI Studio、Vertex AI 两个模型 provider，另含按需启用的 Colab 工具与 Antigravity 子代理。0.1.0 移除的 ACP 模型路由、订阅凭据导入、OAuth 反代和私有额度查询仍属于历史版本。新版 ACP 只负责向原版 Google Agent 委派完整任务。[子代理使用说明](antigravity.md)

## 安装与更新

### npm 包

```console
# 公共 CLI 的 Web profile 示例
dsh plugin --profile web add dsh-google-one

# 需要固定版本时
dsh plugin --profile web add dsh-google-one@0.1.0
```

更新时通过目标插件管理器选择本包的目标版本，或使用目标 CLI 支持的单包更新方式；先核对该入口的 `plugin --help`。不要用不限定包名的批量更新命令替代一次单插件更新。

### 本地产物

Antigravity 子代理首次随源码提交 `1c9e46c` 加入。已发布的 `v0.1.5` 标签早于该提交。从源码试用时，请在含该提交的干净副本中构建并打包，再在目标 DSH Profile 安装刚生成的文件。首次实现提交沿用了包版本 `0.1.5`，同名 tarball 也可能来自旧标签，请核对包内有 `dist/antigravity/index.js`。[首次实现](https://github.com/KouzakiUmi/dsh-google-one/commit/1c9e46cac0669edd7d70691416ed4e37ba9fbe87) · [构建与本地打包](development.md#构建与本地打包)

```console
dsh plugin --profile web add ./dsh-google-one-0.1.5.tgz
```

示例使用公共 CLI 的 `web` Profile，文件名以实际打包结果为准。仓库的发布工作流将发布包上传到 npm。

### Desktop 与启用

- `web` 只是文档示例，不代表实际安装目标。
- **DSH NEXT Desktop 使用随包 DSH Desktop CLI 管理其已初始化的 `desktop` Profile**；独立 npm 公共 CLI 不能代替它。按目标版本要求完全退出 Desktop，执行单包操作，再重开。应用内插件管理页也是可选入口。
- 安装与启用分开。按部署方式重载或重启，让 Host 和 Client 一起生效；仅刷新网页不保证后台已更新。
- 不在受管 Profile 中裸跑 npm / pnpm，不手工编辑其 manifest、锁文件或 bundle 清单。
- 安装后核对包版本、bundle 启用、provider 注册和设置页，再测试连接、生成与工具调用；目录存在或 CLI 返回成功不足以证明运行生效。
- 从 0.1.x 升级：旧版写入的 `acpEnabled` / `proxyMode` / `orchestrator` / `features` / `cliQuotaEnabled` 等键不再被读取，留在配置里也不会报错；模型设置沿用 `modelOverrides`（AI Studio 键带 `aistudio-` 前缀、Vertex AI 带 `vertex-ai-` 前缀）。

官方参考：[插件发布与安装](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish#install-into-a-profile)、[Desktop CLI 与安装所有权](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md)。公开主线文档不是每个旧版安装入口的兼容证明。

## 第一次连接

使用 Gemini 模型时，打开 **设置 → AI Studio** 或 **设置 → Vertex AI**。两条路由默认关闭，保存开关即注册。

### 选择 Google 服务

- **AI Studio**：填 Gemini API key（设置里只存凭据引用名，真实值经宿主凭据接缝解析），保存 `aistudioEnabled` 后点「拉取模型」或「刷新」。用量面板显示此 Host 交给 HTTP 客户端的生成尝试、上游报告的输入 token 和最近限流。窗口为最近一分钟和太平洋时间当天，Host 重启后清空；项目级速率限制见 [AI Studio](https://aistudio.google.com/rate-limit)。
- **Vertex AI**：在运行 DSH 的主机准备 [ADC](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth)（凭据文件或 gcloud CLI 均可），或直接在设置里填服务账号密钥文件路径，在设置中启用 Vertex AI。项目、区域留空可继承[宿主环境变量](configuration.md#配置清单)。保存后点「拉取模型」，从 [Google Model Garden 的发布商目录](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1beta1/publishers.models/list)读取 Gemini 聊天模型，检查新增条目后再次保存。目录读取需要项目允许 ADC 使用 Vertex AI API（含 `serviceusage.services.use`）；拉取不运行推理。实际生成可用性随项目与[区域](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/locations)而变化。「拉取模型」的候选按所选位置裁剪：`global` 提供全部，`us` / `eu` 提供 Flash 线加 Gemini 4，单个区域只提供 2.5 线。生成返回 403 时按上游原话区分——`Access requires an eligible paid billing account` 表示该模型要求合格的付费账单账号，`aiplatform.endpoints.predict` 权限不足则提示授予 `roles/aiplatform.user`。当前走标准 Vertex AI 端点，不支持 Express key。
- **Colab**：用同包的 [`google-one-colab` 工具组件](colab.md)查询 Compute Units 或经审批执行 Python / Notebook。在 DSH 插件页单独启停，默认关闭，不需要切换或启用任何 Antigravity 模式。
- **Antigravity** 由用户在独占的本地 DSH 环境启用。使用与 DSH 相同的系统用户在终端打开官方 `agy` 自行登录，再由父 Agent 用 `subagent_antigravity` 委派工作。已有 OAR 的部署可配置 `antigravity` 别名，指向同一子代理提供方。[启用、登录与 OAR 配置](antigravity.md)

### 凭据与连接状态

设置页区分「已保存配置」「目录已读取」与「上游报错」三种状态，不用上一次成功状态代表当前仍可用。凭据或项目变化会使旧目录失效并重新读取；拉取失败保留同账户已观测目录。

- AI Studio 的 key 未配置或宿主缺少凭据服务时，即使开关打开也不注册可用模型，报 AUTH 可读态。
- Vertex AI 的 ADC 不可用时同样报 AUTH，错误里说明检查宿主 PATH 上的 Google Cloud CLI 和应用默认凭据；插件设置中的服务账号密钥，或 `GOOGLE_APPLICATION_CREDENTIALS` 指定的文件不可用时，不切换到默认用户 ADC（见下）。
- 目录读取与生成是两个阶段：目录能读到不代表该模型在你的项目 / 区域可生成。

### Vertex AI 凭据查找链

`vertexServiceAccountKey` 留空时，按 Google 库的顺序取凭据：

1. 配置的 `vertexServiceAccountKey`（服务账号密钥 JSON 文件路径）；
2. `GOOGLE_APPLICATION_CREDENTIALS` 指向的凭据文件；
3. gcloud 默认的 `application_default_credentials.json`（Windows 为 `%APPDATA%\gcloud`，可用 `CLOUDSDK_CONFIG` 覆盖目录）；
4. 以上文件都不存在或不可用时，调用 `gcloud auth application-default print-access-token`。

凭据文件支持 `authorized_user`（用 refresh token 换 access token）与 `service_account`（用私钥签 JWT 换断言）两种类型；换发在进程内完成，token 只留在内存，不进日志。第 1 步显式配置了密钥时，文件缺失、不可解析或换发失败都直接报 AUTH 可读错误，**不静默退回第 2–4 步**——用户指定了身份来源，换回别的身份会拿到难以排查的权限错误。

### 用量、配额与费用估算

Vertex AI 页底部提供三块信息，数据全部由本插件进程获取：

- **本地用量**：按模型累计每次响应 `usageMetadata` 里的输入 / 输出 / 思考 token 与请求数，按太平洋日滚动（与 Google 计费日一致），每 30 秒自动刷新；Host 重启后归零。429 会记录配额指标、限额 ID 与限额值（如上游提供），以及建议等待时间。
- **配额限额**：通过 Service Usage API（`consumerQuotaMetrics`）读取 `aiplatform.googleapis.com` 的每模型 RPM / TPM / 每日 token 限额，并读取该项目最近 1 小时内各时间序列的最新 Cloud Monitoring 采样。每条采样单独标注区域及时间，不是小时总量、剩余额度或跨项目合计。Google 未导出时以控制台为准。刷新失败时保留同一配置的上次成功结果。
- **费用估算**：把本地累计 token 乘以 Billing Catalog 中 Vertex AI 的标准在线文本单价（服务 ID `C7E2-9256-1C43`）。缺少单价或上游 token 统计的模型不按零计入，合计不全时明确标为部分估算。估算值**不是账单**：不含批量 / 缓存 / Priority / Flex / 长上下文等价目，也不含合同折扣与汇率差异。价格目录首次获取需下载约一万条 SKU（可能耗时数分钟），之后在本机缓存 24 小时（`~/.cache/dsh-google-one/vertex-pricing.json`）。

AI Studio 没有官方配额 API；AI Studio 页的本地用量面板统计的同样是本 Host 进程的请求数与上游报告的输入 token，并在 429 时展示上游返回的配额详情。两边的统计都只覆盖本插件发出的请求，不是项目总量。

## 模型目录与请求项

设置页的模型列表把启用项放在前面。「旧版」表示默认隐藏的历史聊天型号，仍可手动启用；有独立即将下线日期的型号显示「即将下线」。AI Studio 与 Vertex AI 默认只开启 Gemini 4 文本对话模型。两条路由可共享相同的原始 Google 模型 ID，靠 provider 区分；旧的带前缀 ID 仍可续用原会话，配置键也无需迁移。专用的图像生成、语音、视频、音乐和向量嵌入模型不会出现在聊天选择器。

- AI Studio 目录实时发现（`GET /v1beta/models`，过滤 `supportedGenerationMethods` 含 `generateContent` 的文本模型并排除非聊天模态），容量取 `inputTokenLimit` / `outputTokenLimit`，不做 curated allowlist；目录键带 `aistudio-` 前缀。
- Vertex AI 目录来自 Model Garden 发布商目录（按所选位置裁剪候选），目录键带 `vertex-ai-` 前缀；已有模型配置不会被拉取操作删除。
- AI Studio 目录在 Host 内存缓存 5 分钟（按凭据隔离），设置页「刷新」可强制重取；凭据或引用名变化时旧缓存失效。Vertex AI 目录每次「拉取模型」实时读取发布商目录。缓存只含模型信息，不含凭据。
- 设置页的模型列表支持搜索和启停筛选，可设置默认思考档位，并按需展开显示名与上游模型 ID 映射。停用不删除目录条目；映射或默认档位变化会使已有会话在下一轮按新路由请求。映射目标原样写入请求，未登记 ID 不会被静默改写。
- 映射优先于家族 + 档位路由；没有映射时才按「显式选择 → 该模型默认档位 → 官方默认档位」决定最终模型。默认档位未被上游声明时退回官方默认，不指向不存在的选项。
- 官方公告即将下线的家族（见 `src/adapter/model-retirement.ts`）在未显式配置时默认不列入选择器，下线日之前设置页保留条目与「即将下线」徽章，手动启用后恢复显示；下线日已过的家族移出设置页模型列表，其 `modelOverrides` 残留键随保存移除。目录里没有任何档位变体的家族 id **不声明**思考强度菜单（省略 `reasoning` 字段）：宿主把 `efforts: []` 判为非法元数据（`INVALID_MODEL_REASONING`）并使该模型不可用，空数组不等于「没有档位」。
- 上下文容量不填猜测值：已知型号按 [`gemini-control-policy.ts`](../src/adapter/gemini-control-policy.ts) 的能力表声明（Gemini 4 系为 1,048,576），未知型号省略容量。宿主压缩引擎对无容量路由在模型切换 / 溢出恢复时直接报错，因此已知型号必须给出容量；未知型号不猜测。
- 插件设置页里的思考档位跟随 DSH 语言。当前 DSH 原生会话模型菜单直接显示目录中的档位字符串；语言切换不改变档位 ID 或路由。

| 请求项 | 行为 |
|---|---|
| `reasoningEffort` | 标准 Gemini 思考档位路由键，不是采样参数；按型号能力收敛：Gemini 4 Hydrogen / Neon 在 Vertex 为 `low/medium/high`，AI Studio 另有 `xhigh`；Argon 为 `low/medium/high`；3.x 两条路由共用 `low/medium/high` 或 `minimal/low/medium/high`；2.5 线为 `minimal/medium/high`，映射为 `thinkingBudget`（Pro 128 / 8192 / 32768，Flash 与 Flash-Lite 512 / 8192 / 24576），3.x 及以后发送 `thinkingLevel`。不支持的档位报 `UNSUPPORTED_REASONING_EFFORT`。 |
| `maxTokens` | 映射为 `generationConfig.maxOutputTokens`，越界收敛到 1–1,000,000。 |
| `temperature` | 映射为 `generationConfig.temperature`（0–2）；能力表标注不支持自定义温度的型号不发送该字段。 |
| `stop` | 映射为 `generationConfig.stopSequences`，最多 5 条、每条截断到 256 字符。 |

## 出网代理

`proxyUrl` 支持 `http` / `https` / `socks5` / `socks5h`，缺 scheme 按 HTTP，不支持 SOCKS4。留空继承宿主代理，宿主未配置才直连；清空此项不等于强制关闭宿主代理。AI Studio 与 Vertex AI 两条 HTTP 路由共用同一份设置。

- 显式代理先验证，再进行目录读取或生成；非法地址不回显输入材料。**保存的地址非法不会让插件装载失败**：装载期只记一条告警并继续加载，设置卡片因此仍可打开、修正并保存，不必去手改宿主配置文件。真正用到代理的操作各自失败：AI Studio 报 `AGY_INVALID_PROXY`，Vertex AI 折叠成对应的可读错误。修正保存后下一次操作即读取新值。
- `proxyBypass` 与 `localhost` / `127.0.0.1` / `::1` 合并，loopback 始终排除。
- 两条路由使用代理感知的 fetch（`undici` 的全局 dispatcher 与显式设置合并）；显式代理不可用就报错，不静默退回直连。
- 改动后按部署方式重载 Host / 重启 Desktop，确保新进程读到配置；不把页面刷新当作代理已更新。

## 设置页实现边界

设置读取 / 修改使用宿主 `remote.settings.describe()` / `mutate()`，provider 状态使用 `remote.llm.listProviders()`。AI Studio 与 Vertex AI 的目录与操作通过本包贡献的 `remote.agyAistudio` / `remote.agyVertex` 提供；不调用不存在的 `remote.llm.listModels`。

客户端先挂载贡献型 remote。`remote.settings` / `remote.llm` 是宿主已有服务，必须声明依赖；本包的 `remote.agyAistudio` / `remote.agyVertex` 需等挂载后出现，不能预先作为硬依赖阻止自身挂载。

设置草稿与远端快照分离，只提交已修改字段，支持清空。模型列表整份 `modelOverrides` 作为一个字段参与脏值与冲突判断，规范化后比较，避免键序或写回默认值被误判为未保存修改。外部更新产生冲突时提示并可恢复远端值；保存失败保留草稿。加载、只读与保存期间禁用相应编辑，不提供账户切换或目录条目删除。官方下线日已过的家族是例外：其 `modelOverrides` 键在载入时移出草稿并显示为未保存项，保存后删除。已配置但不在当前目录的 ID 只补当前路由的键（`aistudio-` / `vertex-ai-` 前缀），另一路由的键留在配置里。

## 已知限制与绕过

下面这些来自上游 API 或宿主协议层，插件不能完全消除；写在这里避免被误当成故障。

| 限制 | 现状 | 绕过 / 处理 |
|---|---|---|
| AI Studio `INVALID_REPLAY_STATE` | 当前工具历史缺少 Google 思考签名，重试原请求无法补回。 | 重新发起一轮或新会话；插件不伪造入站签名。 |
| 没有逐次计费 token | 上游只返回 `usageMetadata`，宿主拿不到本次会话的累计费用。 | 不估算、不伪造计费数字；用量以 Google Cloud 侧账单为准。 |
| 模型可用性随 key / 项目而异 | 目录会列出对当前 key 或项目不可生成的模型（如 `gemini-2.5-flash` 对新用户停用，生成返回 404 并推荐可用型号）。 | 选择这类模型时 adapter 报可读的 404 上游原话；插件不做逐模型探测过滤，改选目录中可用的模型即可。 |
| 思考档位按型号不同 | AI Studio 与 Vertex 的可用档位不同（`xhigh` 只在 AI Studio 的 Hydrogen / Neon 上）；2.5 线走整数 `thinkingBudget`，3.x 及以后走 `thinkingLevel` 枚举。 | 档位选项随实际映射型号收敛；不支持的档位报 `UNSUPPORTED_REASONING_EFFORT`，不静默降级。 |
| 图片输入未接入 | 两条路由首期只声明文本输入。 | 图片块请求报 `UNSUPPORTED_MODALITY`；先把图片内容转成文本再发送。 |
| 温度并非总可用 | 能力表对 Gemini 4 系与部分 3.x 型号标注不支持自定义温度。 | 这些型号不发送 `temperature`，在 DSH 侧改采样参数不会生效。 |
| Vertex 区域可用性 | `global` / `us` / `eu` 与单区域提供的型号不同，目录按所选位置裁剪。 | 选不到需要的型号时改 `vertexLocation` 后重新拉取；已有模型配置不受拉取影响。 |
| 上下文容量未知 | 未在能力表登记的型号不声明容量。 | 宿主压缩引擎对无容量路由会报错；优先选择已登记型号，或用 `modelOverrides.contextWindow` 显式给出。 |

## 排障

| 现象 / 错误码 | 可能原因 | 检查与处理 |
|---|---|---|
| 模型选择器里没有本插件 | 两条路由开关都关闭，或 Client / remote 未装载 | 在设置页开启 AI Studio 或 Vertex AI 并保存；确认 Host 与 Client 同版本，开发时核对 `$mount` 与依赖，避免让贡献型 remote 等待自身。 |
| `AUTH`（AI Studio） | 凭据服务缺席、引用名不对或 key 未配置 | 核对 `aistudioCredentialRef` 指向的凭据是否存在；宿主需装载凭据 provider（如 `dsh-credentials-local`）。日志不要附 key。 |
| `AUTH`（Vertex AI） | ADC 不可用，或显式文件路径、格式或有效性有问题 | 检查路径是否为完整的 `service_account` JSON（含 `private_key`）、宿主 PATH 上是否有 `gcloud`；显式密钥不可用时不会退回 ADC。 |
| `FORBIDDEN`（Vertex AI 403） | 账单账号不合格，或缺少 `roles/aiplatform.user` | 按错误文案区分：前者改用合格的付费账单账号，后者在 IAM 里补权限。上游原话不进入错误消息。 |
| `INVALID_MODEL` | 模型未配置、映射目标无效或上游 404 | 在设置页重新拉取目录并选择可用型号；核对 `modelOverrides.target` 是否指向存在的 ID。 |
| `UNSUPPORTED_MODALITY` | 请求里带了图片块 | 两条路由首期只支持文本；先把图片转成文本。 |
| `UNSUPPORTED_REASONING_EFFORT` | 所选档位不被该型号支持 | 改用该型号开放的档位；档位列表随映射型号变化。 |
| `AGY_INVALID_PROXY` / 代理相关失败（连接 Google 失败、目录读取超时） | 代理格式、出口或宿主环境继承问题 | 非法地址不阻断插件装载：直接在设置卡片修正 `proxyUrl` 后重载 Host。核对目标 Host 实际继承的环境。 |
| `REQUEST_LIMIT` | 目录或生成响应超过传输预算 | 减少一次性拉取的模型数量；生成侧缩短输出。目录读取超限不会因为缩短聊天输出而改变。 |
| `PROTOCOL_DRIFT` | 上游响应形态与协议预期不符（如文本模型返回媒体输出） | 记录上游 finishReason 与安全原因；改选文本对话型号。 |
| AI Studio 的本地用量不完整 | 上游未返回 `usageMetadata`，或 Host 刚重启 | 面板从 Host 启动后按实际生成请求累积。缺少的历史统计无法补算。 |
| Antigravity 订阅额度读取失败 | 官方 CLI 版本过旧、尚未登录，或未获得本次查询批准 | 在 DSH 所用系统用户下运行 `agy --version`。额度命令需要 1.5.22+。按提示在终端完成升级或登录，再明确请求刷新并批准 `antigravity_usage`。[子代理使用说明](antigravity.md) |

异常失败会回收本次连接并保留可读错误；provider 不声明可安全重试错误码，避免宿主整步重放导致重复生成或工具调用。定位后由用户决定是否重试，不将错误掩盖为成功。
