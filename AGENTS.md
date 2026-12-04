# 项目说明（AGENTS.md）

本文件是 `dsh-google-one` 的项目级入口：说明项目目的、需求与验收标准、设计取舍、实现边界与维护约定。详细契约见 [`README.md`](README.md) 与 [`docs/`](docs/)。

## 当前项目与 Antigravity 委派

`0.3.0` 的设置页标题是 **Google One**。AI Studio 手动 key 直接写宿主凭据库，引用名和模型配置分别随设置草稿保存。Vertex AI 通过 `vertexAuthMode` 选择来源，客户端与 Host 保持相同的旧配置推断。只读来源状态与显式令牌检查共享 `agyVertex.authStatus`，输出限于来源、项目、区域、状态和脱敏提示。目录读取、路由注册和推理权限各自验证。

- `aistudio` 和 `vertex-ai` 是 DSH 模型 provider。Colab 与 Antigravity 子代理各自独立启停，默认关闭。模型参数、模型目录与设置总线仍限各自的 Gemini API 路由。
- 「设置 → Google One → Antigravity ACP」管理 `google-one-antigravity` 组件本身的配置。ACP 草稿和保存与 Gemini API 分开。查看设置只需 Host 提供的组件配置，CLI 的安装、委派、额度读取仍由相应的工具调用触发。
- `google-one-antigravity` 向 DSH 子代理服务注册。每次委派在工作区中创建一个原版 `agy acp` 会话，只传入独立任务的文本。官方 Agent 推理并选择工具，DSH 转交它发出的单次操作权限请求，并将终态和结果投递给父 Agent。[子代理接入与配置](docs/antigravity.md)
- 只在单人独占、子进程服务位于本机的环境启用该组件。首次需要 CLI 时，插件可安装经 Google 发布清单校验的 CLI。登录始终由用户使用同一系统账号在终端运行 `agy` 完成，缺少认证时组件给出指引。订阅凭据与后端访问完全由官方 CLI 管理。手动刷新额度经本次批准后执行 `agy usage --json`（1.5.22+）。[官方 ACP 文档](https://antigravity.google/docs/cli/acp) · [Google 补充条款 §6](https://antigravity.google/terms)
- 变更受影响的 Host、打包和委派协议时，使用模拟 ACP 进程验证批准、拒绝、失败和取消；真实账号与 DSH GUI 的结果单独记录。[开发与验证](docs/development.md)

以下旧版设计记录中的 ACP 模型选择器、代理模式、MCP 工具桥、凭据准备、额度查询与编排在 0.1.0 移除。这些历史规则仅用于核对旧代码，不是新子代理的实现要求。当前组件与维护入口以本节、[组件清单](cordis.patch.yml)和[配置说明](docs/configuration.md)为准。

## 历史项目目的（0.1.0 移除之前）

把 Google 模型接入 DeepSeek Harness：两条互斥的 Antigravity 生成链路 + 两条独立 provider。

1. **ACP 模式（默认）**：模型生成走官方 ACP（stdio, ACP v1），工具执行仍由 DSH 校验、审批与执行。
2. **代理模式（默认关闭，`proxyMode`）**：插件自持 OAuth 登录态，以 agy CLI 线身份直连 Cloud Code Assist（`antigravity-proxy` 路由），不 spawn 官方进程；开启时 ACP 路由注销，关闭时恢复。
3. **AI Studio（默认关闭，`aistudioEnabled`）**：用户自备 Gemini API key 直连 `generativelanguage.googleapis.com/v1beta`（`aistudio` 路由），与 ACP / 代理**并存**（服务不同模型，不参与互斥仲裁）；key 经宿主 credentials 接缝按引用名解析，不存设置明文。

4. **Vertex AI（默认关闭，`vertexEnabled`）**：配置或继承项目、区域，用宿主已有 Google ADC 拉取 Gemini 发布商模型并直连标准 Vertex AI（`vertex-ai` 路由）。

同一个 Host + Web Client bundle 包含上述四行和 [Colab 工具组件](docs/colab.md)。`google-one-colab` 默认关闭，可在 DSH 插件页单独启停，不参与模型路由或设置总线。

npm 包名 `dsh-google-one`、provider ID `antigravity-acp` / `antigravity-proxy` / `aistudio` / `vertex-ai`、内部插件名 `google-one` / `antigravity-proxy-router` / `google-one-aistudio` / `google-one-vertex` 不混用。

## 历史模型适配器需求与验收标准

已确认的产品要求：

1. **对话可用**：在 DSH 里选择 `Antigravity (ACP)` 的模型即可生成，工具调用经私有 loopback MCP 桥回到 DSH 执行，结果回填同一个 ACP prompt。
2. **连接与目录**：设置页能预热连接、连接 / 登录并读取模型目录，两者都不发送聊天 prompt。
3. **模型列表由设置页管理**：用户按模型控制是否出现在 DSH 模型选择器、默认思考档位、显示名与官方模型 ID 映射。
4. **不再维护「默认模型」**：DSH 自带模型选择器负责选模，插件侧不保存第二份「新对话优先模型」。
5. **代理模式默认关闭、可切换**：`proxyMode` 保存即生效；OAuth 先导入官方 CLI 登录态、缺失再 loopback 登录；额度监控复用既有药丸与快照结构，按当前模式取对应账户。
6. **无需 CLI 的代理登录与常驻保存**：代理模式无 CLI 时可直接浏览器 OAuth；设置页保存操作随滚动常驻顶部，展示未保存计数和冲突。设置页可手动拉取当前模式额度；对话药丸采用 subusage 风格的紧凑余量条和简短状态，取数仍由本插件负责。
7. **代理模式不回退 ACP**：只要保存了 `proxyMode`，ACP 路由、登录、预热、目录发现与二进制预读均停用；代理组件缺席或未就绪时显示可读状态，不自动拉起官方进程。对话药丸保留原尺寸且只保留一个额度入口，ACP 预热集中在设置页；展开详情采用分组、窗口并排的紧凑布局。

验收以「目标符合性 + 关键使用流程 + 实际运行证据」共同判断，不以测试通过替代真实账号与 GUI 验收。

## 关键设计取舍

- **Google 原生模型参数**：AI Studio 与 Vertex AI 的逐模型默认值继续走 `modelOverrides`；界面兼容性与请求构包共用 [`gemini-control-policy.ts`](src/adapter/gemini-control-policy.ts)，根据实际线模型和 API 版本暴露能力，不复用 ACP / 代理的档位。原生 DSH 模型契约接收上下文、默认输出和思考档位；温度、停止序列默认值由请求构造层按需应用。
- **模型目录只观测，不自造**：ACP 模式目录来自会话 `configOptions` 与官方 CLI 只读清单；代理模式由 [`model-catalog.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/proxy/model-catalog.ts) 将支持的模型与当前账户的可用项取交集，排除上游停用项。审计快照之外的 Hydrogen 和 Neon 只按已观测档位派发，不借用其他家族的容量和能力。用户设置（`modelOverrides`）只作用于已存在的条目。唯一例外是受约束的合成条目 `antigravity-orchestrator`：只有配置的 planner 与 executor 都已在当前目录可见时才出现，它是插件编排入口而不是观测到的上游模型，条件不满足时不出现在选择器里。
- **编排由插件自己驱动**：`antigravity-orchestrator` 的 planner 与 executor 选择、计划解析、交回判定都在插件内（[`src/orchestrator/`](https://github.com/KouzakiUmi/dsh-google-one/tree/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/orchestrator)），两模式行为一致。代理链路是两次独立上游请求（planner 用独立会话存储，不写 `ContinuationState`）；ACP 链路是独立 planner 会话 + 同会话切模型执行。官方 `gemini-pro-orchestrator-*` 条目保持原样，透传给官方 agent 自己编排。
- **停用 ≠ 删除**：停用只是不列入选择器，已知模型的显示名、上下文容量与路由仍保留，重新启用不会退回裸 ID。
- **退役模型默认关闭但可显式启用**：官方公告即将下线的家族集中登记在 [`model-retirement.ts`](src/adapter/model-retirement.ts)（单一规则源），未显式配置时默认不进选择器，ACP 与代理两链路同口径；目录观测、家族折叠与路由不删除，下线日之前设置页保留条目与「即将下线」徽章，`modelOverrides` 显式 `enabled: true` 优先于默认关闭。client 内置同份表用于徽章，两侧一致性由测试锁定。官方下线日（本地日历日）已过后，设置页把该家族的观测行、补行与残留配置键一律移出列表，残留键移出草稿并显示为未保存项、随保存删除（只读设置下保留原样）；判定与徽章共用 client 内的同一个函数。保存时 `modelOverrides` 以与当前修订号同源的服务端原始值为底：只删已退役键，只有用户改过且相对基线仍有净改动的键（`editOverride` 记在 `dirty.current.touchedIds`，改回原值即移除）以草稿为准；脏值由「仍有净改动或有待删键」判定（`overridesChanged`），显式清空的删除意图保留到远端键消失，未触及的键逐字保留，避免覆盖外部更新或误删另一链路的键；清理说明从待删键派生，撤销后不随刷新重新排入（`dirty.current.retiredDiscarded`）。不在当前目录的已知家族补行用内置名（由退役表与编排预设派生；client 内置 `ORCHESTRATOR_MODEL_ID` / `NAME` 与 [`types.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/orchestrator/types.ts) 的一致性由测试锁定），目录条目始终沿用目录自带的名字。
- **已配置的模型 ID 按链路过滤**：`modelOverrides` 由两条链路共用，代理目录键一律带 `antigravity-` 前缀（auth-core 定义与 live Gemini 家族），ACP 目录键是裸 ID，合成条目 `antigravity-orchestrator` 两边同名。设置页只给当前链路的「已配置但不在目录」的 ID 补行，另一链路的键留在配置里、切回时再出现；判定在 client 的 `belongsToMode`，与退役补行的键写法约定同源。AI Studio 是独立第三路由（`aistudio-` 前缀），`belongsToMode` 对其返回 false，不进 ACP / 代理二元编辑器，其键由该路由经 `readSettings` 自行消费。
- **映射优先于家族路由**：`target` 原样写入 `session/set_config_option`，由官方 agent 判定是否接受；未登记 ID 不被静默改写。没有映射时才走「显式选择 → 该模型默认档位 → 官方默认档位」。
- **默认档位必须存在**：配置的档位若未被官方声明，退回官方默认档位，不指向不存在的选项。
- **整份 map 作为一个字段**：`modelOverrides` 参与草稿脏值与冲突判断，规范化后比较，避免键序或写回默认值被误判为未保存修改；提交时只发改动过的顶层字段。
- **会话复用**：同一 DSH 对话的后续回合只发送新增消息，历史不是已发送前缀的追加、路由或工具目录变化时受控重建。
- **代理请求即停用 ACP**：`proxyMode` 是生成模式的唯一事实源，代理行就绪状态只决定代理路由是否可用，不参与 ACP 回退。代理行缺席、卸载或注册失败时 ACP 仍保持注销，设置页说明代理不可用的原因；Host 控制层同时拒绝 ACP 登录与预热。目录、额度与运行状态统一消费请求模式。草稿只影响待保存设置。
- **目录与额度跟随账户和模式**：设置页通过代理行提供的目录服务读取代理模型，保留隐藏项供重新启用；选择器应用模型设置，准备与派发使用同一份设置快照。手动刷新绕过缓存，失败只可复用同账户已观测目录。账户代际和实际模式共同隔离目录及额度；登录、退出触发刷新，旧在途结果不能写回。
- **登录取消覆盖 token 交换**：OAuth 回调被消费后仍保留当前流程的取消信号；账户保存与清除串行完成。退出使旧刷新失效，本次插件生命周期内保持退出状态，直到用户再次显式连接。
- **连接成功包含只读项目检测**：CLI 导入先校验或刷新 access token，再通过 `loadCodeAssist` 解析已有 Cloud Code Assist 项目；缺项目时给出可读错误，流程与参考插件的只读探测一致。失效登录态可进入 OAuth；状态快照只返回脱敏阶段与账户代际，授权链接仅在显式登录结果中返回。
- **ACP 凭据导入链只读、惰性（issue #23）**：`ensureAcpCredentials` 的官方登录态候选链是「CLI 登录文件 → macOS 钥匙串（`gemini/antigravity`，`go-keyring-base64:` 解码，仅 darwin、经 `ctx.subprocess` 跑 `security`）→ 旧版 `~/.gemini/oauth_creds.json`」，实现在 [`cli-login.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/runtime/cli-login.ts)；既有凭据可用时不碰任何 CLI 来源，换发失败按链依次重试。额度取数（[`quota.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/runtime/quota.ts)）与快照身份（`cliQuotaIdentity`）用同序兜底，CLI 文件与钥匙串一律只读、绝不写回。官方 server 启动环境固定注入 `AGY_ACP_FORCE_FILE_STORAGE=1`（[`agent-link.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/protocol/agent-link.ts) `officialAgentEnv`）：官方 1.5.2 在 macOS 会把钥匙串当 primary 凭据后端而无视 `acp_token.json`，强制文件后端与插件凭据准备自洽。首个 `session/new` 用 `handshakeTimeoutMs` 档（官方冷启动收尾实测约 36 秒），建过会话后回 `requestTimeoutMs`，调用方显式 `timeoutMs` 始终优先。
- **代理模式统一出网**：OAuth 与原生 TLS 请求都使用 `resolveHttpsProxy`，显式 `proxyUrl` 优先，留空继承 Host 的 HTTPS / ALL / HTTP 代理环境；小写变量优先。`proxyBypass` 优先于环境排除列表，命中目标才直连。原生 TLS 不读取全局 fetch dispatcher，不能把宿主 fetch 已走代理当作其出网证据。
- **登录阶段与取消一致**：连接状态区分准备、等待浏览器、完成登录；阶段变化不增加账户代际或重复刷新目录。取消覆盖 OAuth 之前的换发和项目检测，以及回调后的换码与提交；失败原因按授权、项目检测和本地保存分别反馈，重试不受旧回调或监听关闭阻塞。
- **额度读取与拉取分离**：[`quota-remote.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/quota/quota-remote.ts) 的 `read` 只读 [`snapshot-store.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/quota/snapshot-store.ts) 中按模式和账户隔离的快照；Host 定时/事件刷新与手动 `refresh` 共享同一拉取入口。快照原子落盘，不写凭据或原始错误；无可确认身份时不恢复磁盘数据。旧在途结果不得覆盖新账户。代理额度优先使用已保存项目，401/403 仍按原流程换发。
- **伪装口径复用审计实现**：agy 线头、chunked 分帧、OAuth 常量与请求变换取自 `@cortexkit/antigravity-auth-core@3.0.14`（与 dsh-tool-antigravity 0.5.2 同版本）；本包只写有界传输与适配器胶水。与参考实现的差异显式记录：不携带 DSH 归属第二头、单账户不轮转 429、SOCKS 在代理模式报错。
- **代理模式 MALFORMED_FUNCTION_CALL 有界重试**：上游 finishReason `MALFORMED_FUNCTION_CALL` 是模型侧工具参数校验失败（流无合法 functionCall），非本包构包 400。[`adapter.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/proxy/adapter.ts) 仅在**未出块**且未取消时经内部 `malformed-function-call` 传输错误重试一次（`MAX_MALFORMED_RETRIES=1`），耗尽才按该码错误收尾；已出块不重试以免重复文本。诱因多为开放 map / 无 properties 的 object 工具参数（上游模型缺陷）；schema 净化丢弃 `maxItems` 缓解部分变体，但不把开放 object 降格为字符串（不改工具语义）。
- **AI Studio 是独立第三路由，不进互斥仲裁**：`aistudio` 与 ACP / 代理并存（服务用户自备 Gemini key 可达的不同模型），自有设置总线 [`settings-bus.ts`](src/aistudio/settings-bus.ts)（`antigravityAistudioSettings`），开关 `aistudioEnabled` 保存即注册 / 注销，不触碰 `modeBus`。解析层共享 [`gemini-stream.ts`](src/proxy/gemini-stream.ts)（SSE 迭代、块组装、usage / finish / 错误码映射）；[`payload.ts`](src/aistudio/payload.ts) 为标准 Gemini 构造提供 AI Studio replay 校验，不把 agy 哨兵、Claude 特例或图片 offload 带进标准请求。鉴权用 `x-goog-api-key` 头（非 `?key=`），key 经宿主 `credentials` 接缝按引用名 `aistudioCredentialRef`（默认 `AISTUDIO_API_KEY`）按操作解析，不进设置明文 / 日志 / URL；credentials 缺席或 key 未配置时报 AUTH 可读态。出网用普通代理感知 fetch（无端点白名单，标准 Google REST 不需 agy 伪装）。模型目录实时发现（`GET /v1beta/models`，过滤 `generateContent` 文本模型并按线模型名排除音乐 / TTS / 图像 / 视频等非聊天模态），目录键带 `aistudio-` 前缀，`belongsToMode` 排除其进 ACP / 代理二元编辑器。默认启用口径「只开 4」：仅 Gemini 4 系默认进选择器、其余默认关可显式启用（host `endpoints.ts aistudioDefaultEnabled` 与 client 内置同口径函数由测试锁定；`model-settings.ts` 的可选默认启用谓词保证仅改显示名不误启用），模型表启用项置顶。设置页有专属 **AI Studio Tab**（独立开关 + 引用名 + 手动 API key 输入 + 专属模型表）：手动 key 经 `agyAistudio.setKey` 写宿主 credentials（trim 后写入、只写不回显），`keyStatus` 只返回掩码预览；模型表 `aistudioModelRows` 从实时目录 + `aistudio-` 覆盖键建行，复用 `ModelOverrideList`，原生 Google 思考档位在「参数」内按实际 API 型号展示，与 ACP / 代理共用 `editOverride` / 草稿保存路径。`agyAistudio`（models / setKey / keyStatus）描述符合并进同一个 Host contribution 与客户端单次 `$mount`。设计稿与偏差见 [`docs/aistudio-provider-design.md`](docs/aistudio-provider-design.md)。

## 实现边界

- 协议约束不是 OS 沙箱；ACP fs / terminal 与未知原生权限请求一律拒绝。
- ACP 权限提示路由集中在 [`permission-handoff.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/adapter/permission-handoff.ts)：保留旧版元数据和固定标题格式；新版 CLI 的名称和标题须唯一匹配当前会话的桥工具。工具摘要不参加参数诊断，执行仍取自已鉴权的 MCP `tools/call`，由 DSH 审批。
- 私有 MCP 桥使用短注册名 `dsh`（[#26](https://github.com/KouzakiUmi/dsh-google-one/issues/26)），不改宿主工具名或 schema。带工具的 ACP 路由指纹包含桥名；升级后旧映射按 DSH 历史重建，不带工具的映射不受影响。
- 官方 agent 对超约 60KB 的 MCP 工具目录会丢弃工具（issue #18 探针实测）；插件按 `toolCatalogByteBudget`（默认 55000，0 禁用）在发布前把描述总量裁进预算，名称与参数不变，被裁描述带标记并写宿主日志（[`tool-catalog.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/adapter/tool-catalog.ts)）。
- 编排模式的 planner 阶段不经过 DSH 审批：ACP 链路在会话工作目录下运行官方 `mode=plan`，官方内置工具仍会执行只读命令，计划文件写在官方 brain 目录；代理链路的 planner 请求不声明工具。两条链路的 planner 会话都不注册 MCP 桥，DSH 工具只由 executor 轮次调用。
- `temperature` / `stop` 无 ACP v1 会话通道，记录警告并忽略；`maxTokens` 忽略；`reasoningEffort` 是家族 → 档位的路由键。
- 额度与 AI Credits 仅为参考值，不是计费依据；ACP 登录、CLI 登录与代理账户登录是三条链路。
- ACP 上下文容量实测（`usage_update.size`）优先，不把 `used` 记成单轮计费用量；未实测的已知家族用有来源的审计参考回退（[`model-capacity.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/adapter/model-capacity.ts)：auth-core 原生快照 + Neon/Hydrogen 的 2026-11-19 上游实测登记值），因为宿主压缩引擎对无容量路由在模型切换 / 溢出恢复时直接报错（issue #17）；未知家族仍省略容量，绝不填猜测值，审计值不落盘。代理容量来自账户目录的实际线模型（家族取已观测共同上限，既有模型保留审计回退）。设置页只读显示容量并区分实测 / 审计来源，目录输出上限不自动改成请求默认值。
- 代理模式接受图片输入（宿主附件服务在场时，单图 4MP / 1MB、整请求 12MB 内联预算，超预算协商 offload）；附件服务缺席时仅声明文本能力，图片请求报 `UNSUPPORTED_MODALITY`。端点白名单含 Cloud Code Assist 生成、目录、项目、额度方法与 Google token 端点；代理账户凭据不进日志与客户端响应。
- 版本与测试范围见 [README 兼容性矩阵](README.md#兼容性与验证范围)；宽 peer 范围是安装条件，不是全部 Core / 平台实机兼容证明。
- 自定义 LLM 错误统一经 [`llmError`](src/runtime/llm-error.ts) 构造：新宿主走 `fromFailure`，没有工厂方法的旧宿主走原构造函数；两条路径均保留自定义码和 provider 失败事实。
- [`transport.ts`](src/proxy/transport.ts) 区分生成流与普通响应预算；模型目录沿用普通响应预算，[`model-catalog.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/proxy/model-catalog.ts) 再限制条目数。生成单帧和额度接口的限制不随目录改动。
- AI Studio 首期仅文本模态（`inputModalities: ['text']`）：图片块请求报 `UNSUPPORTED_MODALITY`，图像生成 / 视频延后；首期不做 effort→thinkingConfig budget 映射（不猜测预算值），响应里的 reasoning 块仍渲染。key 走用户自己的 GCP 计费，与 agy 订阅额度无关；错误只报 HTTP 状态与脱敏上游原话，429 不自动重试。上游契约已用真实 key 探针核实（设计稿 §11）：`x-goog-api-key` 头鉴权生效、`/v1beta/models` 发现字段吻合、SSE 为裸 `{candidates,usageMetadata,modelVersion,responseId}` 且 CRLF（`\r\n\r\n`）分隔（`iterateProxySse` 原生处理），真实形态已锁进单测。模型可用性随 key 而异：目录含对当前 key 不可生成的模型（如 `gemini-2.5-flash` 对新用户停用、生成 404 推荐 `gemini-3.8-flash`），adapter 报可读 404，不做逐模型探测过滤。宿主 GUI 聊天/工具回填仍待用户实机验收。

## 维护约定

- 字段以 [`src/settings.ts`](src/settings.ts) 的 `Config` 为唯一来源；`LIVE_SETTING_KEYS` 只管理即时字段。设置卡片只编辑即时字段与 `modelOverrides`（逐模型编辑器），并以指引块列出普通配置字段名（并发、二进制、各段超时）——宿主只把 volatile 字段投影进设置文档，也会拒绝 `mutate` 非 volatile 路径，把它们渲染成可编辑控件只会得到「值不是真值、保存整批失败」；`proxyBypass` 仅保留配置兼容性、不显示控制项（有测试锁定）。
- 编排核心只在 [`src/orchestrator/`](https://github.com/KouzakiUmi/dsh-google-one/tree/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/orchestrator) 实现（计划解析、触发判定、提示词、状态存储）；代理与 ACP 适配器只做接入，不改写这些纯逻辑。`orchestrator` 作为整份对象字段参与草稿脏值与冲突判断，与 `modelOverrides` 同模式。
- 附属功能模块只在 [`src/features/`](https://github.com/KouzakiUmi/dsh-google-one/tree/d639e1c6a9547a48ed5a8ee21baba9614d73cc67/src/features) 实现，作为独立于核心 ACP / 代理两条生成链路的可插拔能力（Google One / Google AI Pro 订阅的附属项，如图像生成）。契约分三块：`types.ts`（`FeatureSpec` / `FeatureMount` / `FeatureContext`，模块只经注入的 `FeatureContext` 与宿主通信，不直引适配器内部类）、`registry.ts`（`FEATURE_SPECS` 规格表 + `FEATURE_MOUNTS` 实现表，**加载期双向校验**：有规格无实现 / 有实现无规格 / 重复 id 都直接抛错，阻断装载、不静默失效；`createFeatureRegistry` 按开关与当前生成模式差量 mount/unmount，`sync` 的 `force` 选项用于宿主能力后到时先卸载再重挂，纯逻辑可独立单测）、`feature-runtime.ts`（装配进宿主生命周期：订阅 `modeBus` 与 `loader/volatile-update` 的 `features`，即时同步不重载宿主；暴露 `resync(force)` 供宿主在 tools / attachments 后到时补挂；dispose 卸载全部）。`FeatureContext` 暴露宿主能力钩子：`declareEndpoints`（仅放行 https + 已知 Google 域，`validateFeatureEndpoints` 纯校验；端点白名单的实际消费在代理传输层 wire-identity，已含 Cloud Code Assist 生成方法）、`catalogChanged`、`proxyCredential`、`readImage`、`registerTool`（注册 DSH 工具，tools 服务缺席返回 undefined、模块降级）、`attachments`（惰性 getter，`saveImage`/`saveFile` 写入面）、`proxyTransport`（复用宿主行 agy 线传输，固定头序，通用 fetch 会重排头不能替代）。`features` 是 volatile 即时字段（进 `LIVE_SETTING_KEYS` 与 `liveHostConfig` getter），整份字典参与草稿脏值与冲突判断，与 `modelOverrides` / `orchestrator` 同模式。新增功能 = 在 `specs.ts` 加 `FeatureSpec` + 在 `mounts.ts` 登记 mount + client.js 内置 `FEATURES` 显示元数据（id / defaultEnabled 与 host 由 `tests/client-loader.test.ts` 锁定一致），三处缺一即加载期报错。已接入的 `image-gen`（`compatibleModes: ['proxy']`）注册 `agy_image_generate` 工具，走工具路径生成图片（不经过核心 SSE 解析、不改 5 处 image 输出过滤、不把图像模型塞进 DSH 模型选择器），协议口径对齐同 auth-core 版本的 `dsh-tool-antigravity` 0.5.2；视频等尚未在规格表登记，避免给出未验证的能力入口（AI Studio 是独立组件行，不在 features 工具框架内）。
- 模型默认、旧版标记、非聊天型号过滤和显示名整理集中在 [`model-catalog-policy.ts`](src/adapter/model-catalog-policy.ts)，构建时经 [`client-bundle.mjs`](scripts/client-bundle.mjs) 注入独立客户端。AI Studio 与 Vertex AI 默认只开 Gemini 4；ACP / 代理继续保留其他聊天模型的原默认（历史 Gemini 和退役家族关闭）。[`model-settings.ts`](src/adapter/model-settings.ts) 负责覆盖值；配置 schema 不填充 `enabled`，以区分默认取值与显式开关。ACP 的设置目录包含未启用的已观测聊天模型，宿主选择器只读取已启用项。
- 代理模式的线身份、传输、凭据、payload 与路由分别在 [`src/proxy/`](src/proxy/) 下独立模块；模式总线（`mode-bus.ts`）是互斥语义的唯一实现处。端点无关的 Gemini 流解析共享层在 [`gemini-stream.ts`](src/proxy/gemini-stream.ts)，代理与 AI Studio 同消费，改动须以两链路测试全绿为门槛。
- AI Studio 独立 provider 只在 [`src/aistudio/`](src/aistudio/) 实现（`endpoints.ts` / `payload.ts` / `discovery.ts` / `replay.ts` / `adapter.ts` / `settings-bus.ts` / `remote.ts` / `index.ts`）；组件行经 `cordis.patch.yml` 第三行与 `package.json` 的 `./aistudio` 导出装载，弱注入宿主设置总线 `antigravityAistudioSettings` 与可选 `credentials`。新增即时字段同步 `LIVE_SETTING_KEYS` / `liveHostConfig` getter / client `FIELDS` 三处（一致性由测试锁定），新增 UI 文案同步 `client-i18n/en-ui.js` 字典。
- 客户端 [`src/client.js`](src/client.js) 不得导入 Node 原生模块；`remote.settings` / `remote.llm` 必须逐个声明注入。一个包只注册一次 Host Typert contribution、只执行一次客户端 `$mount`，合并 `agyQuota`、`agyProxyAccount` 与 `agyAistudio` 描述符；宿主拒绝重复 package-face / Remote package 身份。
- 插件设置页与额度药丸通过 `ctx.locale` 订阅 DSH 当前语言，中文语言显示简体中文，其他语言回落英文；动态通知保留原文键与参数，在渲染时翻译，切换不重挂设置草稿。当前宿主原生模型选择器只接收字面字符串，目录的思考档位以英文显示，路由 ID 不随语言变化。
- 行为改动后同步更新 `docs/changelog.md`、`docs/configuration.md`、`docs/reference.md` 与 `docs/development.md` 的验证矩阵，并核对 `scripts/preview-kit.mjs` 的离线预览夹具。
- client 退役日期用例以 `vi.setSystemTime` 和本地日历时间固定测试时钟，并在用例结束时恢复。`scripts/preview-ui.mjs` 将真实客户端与 React 装入离线页面，使用模拟宿主提供已配置、首次使用、失败三类场景。修改控件后重新生成并核对预览。[预览方法](docs/development.md#离线界面预览)
- 验证入口：`npm run typecheck`、`npm test`、`npm run build`（`npm run check` 顺序执行三者）。DSH 核心模块的运行时导入使用宿主 peer，不加入生产 `dependencies`；开发和测试用同一套 Core 版本。依赖更新还需复检 Linux 目标的 npm 锁文件。
- Vertex AI 存放于 [`src/vertex/`](src/vertex/)，经 `antigravityVertexSettings` 接收即时配置；项目与区域留空先读宿主 `GOOGLE_CLOUD_*`，再读 `VERTEXAI_*`，区域最后兜底 `global`。`agyVertex.models` 合并进已有 Typert contribution，用同一 ADC 分页读取 Model Garden 发布商目录；用户拉取后把候选合并到模型草稿，保存才进入 `vertex-ai-` 选择器，手填条目保留。目录读取不发推理，与实际生成区域可用性分开。与 AI Studio 共用标准 [Gemini 请求构造](src/adapter/gemini-payload.ts)，各自校验 replay 来源；三条 Gemini HTTP 路由共享 SSE 组装层。
- Vertex 位置与模型的关系由 [`location-models.ts`](src/vertex/location-models.ts) 单点定义（`global` 全量、`us` / `eu` 为 Flash 线加 Gemini 4、单区域仅 2.5 线，上游实测快照，因为 Vertex 没有按位置列出模型的接口）：目录发现按所选位置过滤候选，选择器按同一张表过滤已配置项，`resolveModel` 仍接受手填 ID。
- [`src/vertex/adc.ts`](src/vertex/adc.ts) 负责 `auto`、`service-account`、`environment`、`gcloud` 四种鉴权方式。旧配置没有模式且已有密钥路径时沿用 `service-account`。显式文件和环境变量凭据必须保留选择的身份，所有获取到的访问令牌仅在 Host 中使用。[模式行为](docs/configuration.md#vertex-ai-凭据来源)
- Vertex 403 由 [`adapter.ts`](src/vertex/adapter.ts) 的 `readForbiddenGate` 分类：`eligible paid billing account` 报「需要合格付费账单账号」，`aiplatform.endpoints.predict` 报「缺少 `roles/aiplatform.user`」，其余 403 保持通用文案；上游原话不进入错误消息。
- ACP 与代理模式已于 0.1.0 整体移除（`acpEnabled` / `proxyMode` 等键不再被读取，残留在旧配置里会被忽略），插件只保留 AI Studio 与 Vertex AI 两条标准 API 路由。旧版含插件直接使用订阅凭据和把 Antigravity 用作 DSH 模型 provider 的路径；当前条款及新子代理设计见 README；`src/index.ts` 不再有 `syncModeRoutes` 的互斥仲裁。
- AI Studio 本地计量只在 [Host 内存](src/aistudio/usage.ts) 保留，每个真实凭据隔离。网络边界为交给 HTTP 客户端的生成尝试，token 来自上游响应；`agyAistudio.usage` 读取本地快照。
- Colab 由 `dsh-google-one/colab` 导出，默认关闭。涉及执行、文件或运行时生命周期的工具先请求一次性审批，并绑定组件所配置的命名会话。Notebook 使用临时副本，下载文件作为附件返回。发现会话与余额查询可在尚未选定会话时进行。[配置与工具边界](docs/colab.md)
- AI Studio 与 Vertex AI 可并存。按保存的设置注册路由。更改凭据来源、项目、区域或网络后，旧检查、目录和用量结果不能写回当前范围。用量面板展开后才发起读取。
- 真实环境验收包括 Antigravity 登录后执行与桌面审批、新版 Vertex 四种来源在已授权项目上的端到端使用，以及 Colab 真实会话资源、文件传输和执行。历史上游验证、模拟测试与本地预览分开记录。[验证记录](docs/development.md)
