# 开发、验证与发布

[返回主页](../README.md) · [使用参考](reference.md) · [配置](configuration.md) · [更新记录](changelog.md)

## 项目结构

本包是独立的 DSH Host + Web Client bundle，不修改宿主 Core。

| 入口 / 目录 | 职责 |
|---|---|
| [`src/index.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/index.ts) | Cordis apply / dispose；**只把即时配置投影成设置总线**（`antigravityAistudioSettings` / `antigravityVertexSettings`），不注册生成路由、不 spawn 任何进程、不持有登录态 |
| [`src/adapter/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/adapter/) | 两条 HTTP 路由共用的模型目录策略、显示名整理、退役表、标准 Gemini 请求构造（`gemini-payload.ts`）、参数能力表（`gemini-control-policy.ts`）、工具 schema 净化（`gemini-tools.ts`）与请求项归一（`request-options.ts`） |
| [`src/aistudio/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/aistudio/) | AI Studio 独立 provider（默认关闭，组件行 `google-one-aistudio`）：Gemini API key 鉴权（经宿主 credentials 接缝）、`/v1beta/models` 实时发现、标准 Gemini REST payload、`aistudio` 路由、设置总线与本地用量计量 |
| [`src/vertex/`](../src/vertex/) | Vertex AI 模型路由。按保存的 `vertexAuthMode` 选身份，`agyVertex.authStatus` 提供配置观测与显式令牌检查。该路由还负责目录发现、区域过滤、生成、用量、配额与计价。 |
| [`src/proxy/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/proxy/) | 只剩端点无关的 Gemini HTTP 共享层：`gemini-stream.ts`（SSE 迭代、块组装、usage / finish / 错误码映射）、`gemini-parts.ts`（块与 replay 片段）、`transport.ts`（生成流与普通响应预算）。代理模式本体已移除 |
| [`src/runtime/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/runtime/) | 通用运行时：宿主错误构造（`llm-error.ts`）、代理环境解析（`proxy-env.ts`）、代理感知 fetch（`proxied-fetch.ts`）、日志脱敏（`redact.ts`）、模型快照（`model-snapshot.ts`） |
| [`src/colab/`](../src/colab/) | Colab 命名运行时发现与管理、脚本和 Notebook 执行、工作区上传与附件下载。组件按宿主生命周期管理审批与子进程。 |
| [`src/antigravity/`](../src/antigravity/) | 独立的一次性 ACP 子代理。为一个完整任务准备官方 CLI、创建会话、处理请求及进程退出 |
| [`src/client.js`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/client.js) | 惰性 CommonJS 客户端与设置卡片；无 Node 原生导入。构建时由 [`scripts/client-bundle.mjs`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/scripts/client-bundle.mjs) 把 `@include` 的 [`src/client-i18n/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/client-i18n) 片段内联成单文件 |
| [`src/client-i18n/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/src/client-i18n) | 客户端界面 i18n：`core.js`（`t()` / `msg()` 与语言判定）、`en-ui.js`（界面英文字典）、`en-host.js`（Host 固定状态文本的英文字典）；键是中文原文，缺译回落中文。新增文案必须同步字典，`tests/client-i18n.test.ts` 会拦截缺项与占位符不一致 |
| [`src/settings.ts`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/src/settings.ts) | 完整 Config 与默认值；`LIVE_SETTING_KEYS` 只含保留的即时字段 |
| [`model-catalog-policy.ts`](../src/adapter/model-catalog-policy.ts) | 各路由共用的聊天型号过滤、代际默认和显示名整理，构建时注入独立客户端 |
| [`src/adapter/gemini-payload.ts`](../src/adapter/gemini-payload.ts) | AI Studio 与 Vertex AI 共用的标准 Gemini REST 请求构造 |
| [`src/adapter/gemini-control-policy.ts`](../src/adapter/gemini-control-policy.ts) | 已确认型号的参数能力表；Host 解析与客户端按同一 REST 版本取档位和容量 |
| [`cordis.patch.yml`](../cordis.patch.yml) | Host、AI Studio、Vertex AI、Colab 与 Antigravity 委派组件的装载和默认启用状态 |
| [`tests/`](https://github.com/KouzakiUmi/dsh-google-one/tree/main/tests/) | 隔离 runtime、真实 React renderer 与回归测试 |

模型 provider ID 为 `aistudio` 和 `vertex-ai`。`google-one-antigravity` 注册到宿主的子代理服务。接入 OAR 时，工具按已配置的别名启动此提供方；官方 CLI 的权限请求交由本插件处理。[接入说明](antigravity.md)

## 依赖与契约基准

以 [`package.json`](../package.json) 与 [`package-lock.json`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/package-lock.json) 为准：

| 依赖 / 协议 | 当前基准 | 核验边界 |
|---|---|---|
| DSH `dsh-llm` / `dsh-subprocess` / `dsh-typert-protocol` | 宿主 peer；开发基准 `0.2.3-alpha.3` | 共享宿主模块；工作区同版运行类型检查和测试 |
| `dsh-attachment` | 宿主 peer；开发基准 `0.2.3-alpha.3` | 附件服务仍按功能注入；Colab 附件写入使用 |
| `dsh-credentials` | 宿主 peer；开发基准 `0.2.3-alpha.3` | 提供 AI Studio 凭据引用校验；密钥由宿主凭据服务管理 |
| `dsh-subagent` / `dsh-tool-subagent` | 可选宿主 peer，开发基准 `0.2.3-alpha.3` | 注册 Antigravity 提供方与独立委派工具；OAR 使用同一个子代理注册表 |
| Cordis | 开发依赖 `4.2.0-alpha.2` | 生命周期与注入契约 |
| undici | `8.12.3` | 本包直接依赖，两条 HTTP 路由的代理感知 fetch；SOCKS5 可能输出实验性 API 警告 |
| React / test renderer | `18.3.1` | Client 使用宿主 React；renderer 是测试开发依赖，不是生产私带的 UI 运行时 |

0.1.0 随旧模型适配器移除了 `@agentclientprotocol/sdk`、`@modelcontextprotocol/sdk`、`@cortexkit/antigravity-auth-core` 和 `yauzl` 的运行时依赖。当前子代理直接实现 ACP v1 的 stdio 客户端，启动官方 `agy acp`。安装器按 Google 发布清单下载对应平台的 CLI，并核对 SHA-512。[协议实现](../src/antigravity/session.ts) · [CLI 安装器](../src/antigravity/install.ts)

各 `dsh-*` peer 使用 `>=0.2.2-rc.1 <0.2.2-rc.3 || >=0.2.2-rc.5 <0.2.3-0 || >=0.2.3-alpha.3 <0.2.4-0`（0.1.57 起放行 `rc.1 / rc.2` 并拒绝 `rc.3 / rc.4`；0.2.3-alpha.3 起并入 `0.2.3` 预发布线，仍拒绝 `0.2.3-alpha.2` 与更早、下一补丁预发布），Cordis 使用 `~4.1.0 || ~4.2.0-alpha.2`。npm 校验实际解析到的 peer；DSH 用 Core 自身的版本校验 `dsh-*` 范围。`<0.2.4-0` 排除下一补丁的预发布版。类型与测试所用的 DSH 包也固定为同一基准，锁文件测试会检查间接依赖，桌面探针会检查编译产物使用宿主模块。更新锁文件后用 Linux 目标的 `npm ci --dry-run --ignore-scripts` 复检可选平台依赖。

## 构建与本地打包

需要 Node.js `>=22.19`。先检查依赖和脚本，在开发工作副本准备依赖：

```console
npm ci --ignore-scripts
npm run check
npm pack --dry-run --json | node scripts/check-npm-pack.mjs
npm pack
```

`check` 顺序执行 `typecheck`、`test`、`build`：构建由 TypeScript 输出 `dist/`，再通过 [`scripts/copy-client.mjs`](https://github.com/KouzakiUmi/dsh-google-one/blob/main/scripts/copy-client.mjs) 内联客户端 i18n 片段并输出 `dist/client.js`。`dist/` 不提交到 Git，但发布包必须包含它。

**本包的构建由 `npm run check` 显式执行。** 打包清单收录编译产物、组件 patch、语言文件、Profile 迁移脚本及文档。npm 会收录 `docs/` 内的本地草稿；从干净工作副本打包，并在安装前核对文件清单。

检查 tarball 的包名 / 版本、导出入口、客户端、patch 和文档后，再通过目标 DSH 插件管理入口安装。工作区构建、包内容检查、Profile 安装、启用与真实调用分别验证。

主包构建包含 Colab 和 Antigravity 的 Host 入口。要用本机 DSH NEXT 验证组件装载，请让 `DSH_NODE_EXECUTABLE` 指向安装的 Desktop Electron，并将环境变量 `DSH_INSTALL_DIR` 设为该安装的 `resources/app.asar` 路径。下列 Git Bash 命令在隔离环境运行，使用模拟任务与响应。

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/check-desktop-compat.cjs
```

## Antigravity 委派验证

本机对照的宿主为 DSH NEXT 2.0.25-next、Core 0.2.3-alpha.3。回归验证覆盖两层：组件加载与委派入口，以及模拟 ACP 会话的初始化、单次文本任务、权限和终态。保持 AI Studio / Vertex AI 的模型 selector 与工具委派分别验收。

2026-12-05 在 Windows 空白用户目录运行原版 `agy acp`（CLI 1.5.19），以 `dsh-google-one` 身份协商到 ACP v1；`session/new` 返回未登录错误 `-32000`，未发送生成请求。桌面安装包中的独立委派工具与 OAR 工具均在隔离宿主中将任务转交到 `google-one-antigravity`，测试使用模拟的任务投递服务。

同日在另一空白 Windows 用户目录运行插件的自动安装入口。它从 Google 下载了 252,955,888 字节的 CLI，通过发布清单的 SHA-512 校验后安装。实际运行 `agy --version` 得到 `1.5.24`，`agy acp --help` 声明支持 stdio。第二次查找复用同一可执行文件。在空白账号环境中，`agy usage --json` 以状态码 1 退出并提示认证。已登录用户的实际余额和桌面审批交互仍待验收。

| 场景 | 核对方法 |
|---|---|
| 关闭、新装及旧配置 | 载入 bundle 并关闭子代理；此时不应下载、启动 CLI 或触发登录。旧 `acpEnabled`、`proxyMode` 和模型目录不能隐式启用委派。 |
| 设置页 | 用关闭的组件打开「Google One → Antigravity ACP」，核对启停、独占声明、独立工具和 CLI 路径。使用隔离配置测试保存、重新读取、权限不足和并发更改。实际用户环境可编辑再撤销草稿，保留其原有独占声明和组件状态。 |
| 安装和身份 | 在临时用户环境验证已安装复用、缺程序时自动安装及安装失败。确认官方 CLI 负责登录，组件没有订阅凭据读取和私有额度 HTTP 调用。 |
| 模拟 ACP | 每个任务使用真实插件身份和新会话，查看收到的任务、官方权限选项、一次性批准、拒绝和取消；断开或限流后检查是否重复派发。 |
| 订阅额度 | 逐次确认人工批准后通过 CLI 1.5.22+ 的 `usage --json` 取数。模拟旧版本、缺少额度、意外输出和包含用户标识的 JSON，检查不会执行 prompt、透传自由文本或泄露账号。 |
| 真实账号与桌面 | 在独占测试账号和临时工作区，分别批准及拒绝一个需请求权限的文件改动，对照实际差异；取消进行中的任务，验证父 Agent 收到的终态。确认独立工具与 OAR 都将结果交回发起它的父 Agent。该项待实机验收。 |

## 0.3.0 本地验证

本版覆盖以下验收场景。使用隔离宿主或模拟响应的步骤不会消耗个人账号权益。

| 检查 | 已覆盖与仍需实测的范围 |
|---|---|
| 构建与测试 | `npm run check` 执行类型检查、Vitest 及生产构建。`tests/client-interaction.test.ts` 使用真实 React 状态与效果，覆盖凭据缺失和只读、显式 Vertex 检查、四种模式、保留旧路径、跨范围迟到结果、共享代理草稿、按需用量与键盘页签。 |
| Vertex 凭据边界 | `tests/vertex-adc.test.ts`、`tests/vertex-remote.test.ts` 使用隔离文件与模拟 HTTP/子进程，核对显式来源、获取令牌的行为和状态投影。真实 Google 项目逐一验证四种方式、IAM 与计费权限仍需单独执行。 |
| Colab 工具 | `tests/colab.test.ts`、`tests/colab-sessions.test.ts` 和 `tests/colab-files.test.ts` 使用模拟运行时验证审批、命名目标、创建与回收、代码执行、文件范围、附件与传输完整性。CLI 命令依据 0.8.0，上游支持 Linux/macOS。真实 Colab 配额、VM 分配、Notebook 输出、文件传输和停止后的资源释放仍需授权账号验收。[Colab 验证范围](colab.md#验证范围) |
| 本机 Desktop | 在 DSH NEXT 2.0.25-next / Core 0.2.3-alpha.3 的真实设置窗口核对侧栏和页内标题均为 Google One。Vertex 下拉菜单显示四种来源，试选服务账号会显示路径输入、暂停检查未保存的凭据；撤销可恢复原来源。此检查未发起 Google 推理。 |
| 发行包 | 产物应含五个组件入口、组件元数据与语言文件。用 `npm pack --dry-run --json` 核对文件清单，从实际 tarball 安装到隔离 Profile 才能核实装载。正式发布由 GitHub Actions 在版本标签上运行测试、检查 npm 包内容并通过 OIDC 发布。 |

## 0.1.0 历史验证矩阵

0.1.0 本地检查日期：**2026-11-30**（Asia/Hong_Kong，适配 DSH Core `0.2.3-alpha.3` / Cordis `4.2.0-alpha.2` 后复检）。0.1.58 及更早版本的复检日期与范围见 [Git 提交记录](https://github.com/KouzakiUmi/dsh-google-one/commits/main/) 与 [更新记录](changelog.md)；那些条目描述的 ACP / 代理 / 编排 / 附属功能 / 额度药丸已在 0.1.0 移除，不再适用。

| 验证项 | 状态与范围 |
|---|---|
| TypeScript | `npm run typecheck` 通过（2026-11-29，Android proot / aarch64、系统 Node） |
| 构建 | `npm run build` 通过（`tsc -p tsconfig.build.json` + `dist/client.js` 内联产物） |
| 测试 | 2026-11-29：`npx vitest run` 为 **27 个文件 / 308 项全绿**（含新增 `tests/vertex-usage.test.ts`、`tests/vertex-pricing.test.ts`）。 |
| 模块结构 | `src/` 下只剩 `adapter/`、`aistudio/`、`client-i18n/`、`colab/`、`runtime/`、`vertex/`、`proxy/`；`proxy/` 只剩 `gemini-stream.ts` / `gemini-parts.ts` / `transport.ts`。`pool/`、`protocol/`、`bridge/`、`quota/`、`orchestrator/`、`features/` 已删除，`package.json` 的 `./proxy` 导出与 `cordis.patch.yml` 的代理组件行同步移除。 |
| 设置字段 | `LIVE_SETTING_KEYS` 与 `liveHostConfig` getter 只含 `modelOverrides`、`proxyUrl`、`proxyBypass`、`aistudioEnabled`、`aistudioCredentialRef`、`vertexEnabled`、`vertexProject`、`vertexLocation`、`vertexModels`、`vertexServiceAccountKey`；`tests/settings-schema.test.ts` 覆盖默认值、越界拒绝与 volatile 标记。 |
| AI Studio | `tests/aistudio-discovery.test.ts`（发现过滤 / 容量 / 去重 / 分页 / catalogId↔wireModel / 段转义 / URL 不含 key / 非聊天模态过滤 / 仅 4 系默认启用谓词）、`tests/aistudio-payload.test.ts`（标准 Gemini contents / systemInstruction / 思考 thought:true / 工具绑定 / 错误结果 / 孤立结果 PROTOCOL_DRIFT / replay 签名回填与块签名优先 / generationConfig / temperature 越界 / 工具净化 / 图片 UNSUPPORTED_MODALITY）、`tests/aistudio-adapter.test.ts`（直挂 candidates 文本 / 思考 / 工具流、多轮 thoughtSignature 经 replay 回填、usage、`x-goog-api-key` 头鉴权且 URL 不含 key、HTTP 401/429/400 映射、缺 key AUTH 不发请求、凭据接缝拒绝→可读 LlmError、空响应 EMPTY_RESPONSE、目录缓存 TTL/force/失败保留、原始模型 ID 与旧前缀别名、32 KiB 签名经 Host BlockAssembler 完整续轮、target 改写线模型、真实上游帧形态 CRLF + modelVersion/responseId、目录外 INVALID_MODEL、默认仅 4 系进选择器）、`tests/aistudio-settings-bus.test.ts`、`tests/aistudio-remote.test.ts`（models / setKey / keyStatus / usage 描述符与脱敏）、`tests/aistudio-usage.test.ts`（本地计量按凭据隔离）。全部为注入依赖的合成测试（mock fetch / SSE）。 |
| Vertex AI | `tests/vertex-adc.test.ts` 锁定凭据查找链顺序（显式 `vertexServiceAccountKey` → `GOOGLE_APPLICATION_CREDENTIALS` → gcloud 默认 `application_default_credentials.json` → `gcloud auth application-default print-access-token`）、`authorized_user` 换 refresh token、`service_account` 签 JWT 换断言、显式配置或环境变量凭据不可用时不切到默认 ADC、Windows 混合大小写环境键和 `%APPDATA%` 展开、带中文/空格/BOM 的密钥文件、token 不进日志；`tests/vertex-discovery.test.ts` 覆盖发布商目录读取与按位置裁剪；`tests/vertex-location-models.test.ts` 锁定 `global` / `us` / `eu` / 单区域候选表；`tests/vertex-adapter.test.ts` 覆盖 `x-goog-user-project` 头、403 的 billing / iam 分类、replay 归属与流式工具回填；`tests/vertex-router.test.ts` / `tests/vertex-remote.test.ts` 覆盖路由注册 / 注销与目录投影；`tests/vertex-usage.test.ts` 覆盖本地 token 计量、身份切换重置与 429 详情；`tests/vertex-pricing.test.ts` 覆盖 Billing Catalog SKU 解析、模型 ID / 区域变体匹配、重复分页与不完整估算；`tests/vertex-quota.test.ts` 验证项目选择、同模型跨区域区分、分页与采样异常。合成依赖。 |
| 共享 Gemini 层 | `proxy/gemini-stream.ts` 的 SSE 迭代、块组装、usage / finish 与错误码映射由 AI Studio 与 Vertex 两侧测试共同覆盖；`proxy/transport.ts` 的生成流与普通响应预算有独立用例。 |
| 模型目录策略 | `tests/model-catalog-policy.test.ts`（非聊天模态过滤、代际默认、显示名整理）、`tests/model-settings.test.ts`（默认关闭与显式启用优先、`modelOverrides` 规范化）、`tests/model-retirement.test.ts`（退役表家族键归一、档位 ID 命中、日期与迁移字段）。 |
| 设置交互 | `tests/client-interaction.test.ts` 中仍有效的用例覆盖即时字段输入框一致性、逐模型 `modelOverrides` 编辑 / 搜索 / 启停筛选 / 保存回读 / 草稿 / 冲突 / 只读，以及 AI Studio / Vertex 专属页；已移除功能的旧用例待清理（见「测试」一行）。不替代真实宿主设置服务或 GUI 验收。 |
| 客户端 i18n | `tests/client-i18n.test.ts` 覆盖字典完整性、占位符一致性与 `t()` 行为；未在安装后的桌面 GUI 验证语言切换。 |
| Colab | `tests/colab.test.ts` 覆盖固定 argv、一次性审批、Notebook 临时副本、附件写入与退出边界；真实账号余额与 Notebook 远程执行未验收。 |
| 代理（出网） | `tests/proxy-env.test.ts` 覆盖 HTTPS / ALL / HTTP 优先级、显式值覆盖及清空恢复、`NO_PROXY` 合并与 loopback；`tests/proxied-fetch.test.ts` 覆盖动态变更与清空、失败不直连、卸载释放、装载期非法地址不阻断插件。不是 Google 网络可达性保证。 |
| 清单兼容 | `tests/manifest-compat.test.ts` 锁定五个 `dsh-*` peer 的边界写法；`tests/llm-error.test.ts` 覆盖 `fromFailure` 与旧构造函数两条路径；`tests/redact.test.ts` 覆盖日志脱敏。 |
| 真实上游 / GUI | 2026-11-29 用真实 GCP 项目 `vertex-516117` 实测了 Service Usage 配额指标（v1beta1）、Cloud Monitoring 配额时序（该账号无数据）与 Billing Catalog 的 Vertex AI SKU / 单价拉取；Vertex 真实生成已用 `gemini-3.7-flash@global` 验证。未验收：安装后的桌面 GUI 全流程、真实 Colab 账号与 Notebook 执行。已有 AI Studio 真实 key 探针结论见[技术记录](aistudio-provider-design.md#11-真实-key-探针核实结论2026-11-27)，那次探针早于 0.1.0，不能替代本版验收。 |
| 非 Windows | 有平台分支（ADC 的 Windows gcloud 路径、代理环境变量大小写），未实机验收。 |
| 生产依赖漏洞 | `check` 不包含漏洞审计；没有单独成功审计证据就不声明通过。 |

历史 CLI 与 ACP 时代的真实账号记录见 [Git 提交记录](https://github.com/KouzakiUmi/dsh-google-one/commits/main/) 中的 0.1.x 条目。那些记录不是本次重新执行，也不能代替当前 npm 包安装后的验收。

### 离线界面预览

```console
node scripts/preview-ui.mjs
```

脚本在 `.local-preview/` 生成交互页面。`settings-first-run.html` 使用全新配置，`settings-error.html` 模拟服务失败，`settings-aistudio.html` 和 `settings-vertex.html` 使用已配置的数据，`settings-vertex-light.html` 使用浅色主题。`settings-models.html` 仍可作为 AI Studio 模型页入口。

`settings-antigravity-first-run.html` 显示默认关闭的 ACP 组件。`settings-antigravity.html` 和 `settings-antigravity-oar.html` 分别显示独立工具与仅 OAR 的配置。其余四个 ACP 预览分别覆盖所有者只读、访客、组件缺失和宿主管理服务不可用。访客看不到宿主 CLI 路径。浏览器验证在 360 与 760 像素宽度切换中英文和深浅主题，共检查 56 种组合。

预览加载本地 React 与构建自 `src/client.js` 的真实组件，模拟 DSH 设置、目录与凭据服务。可操作页签、草稿、保存、模型和用量控件；这些操作只改变预览数据。通过浏览器调整宽度与主题，检查长路径、按钮、键盘焦点及状态提示。Desktop 原生设置壳、真实云身份、项目权限与账单需在各自环境中另行验收。

### 历史验证记录

0.1.0 之前的逐版本验证记录（ACP 握手与冷启动、worker 池与排队、编排双链路、附属功能注册表、额度快照与药丸定位、解压守卫等）见 [Git 提交记录](https://github.com/KouzakiUmi/dsh-google-one/commits/main/) 中对应版本的 `docs/development.md`。那些功能已在 0.1.0 移除，记录只作历史证据，不代表当前行为。

## 维护与发布到 npm

现有工作流为 [Publish package](https://github.com/KouzakiUmi/dsh-google-one/actions/workflows/publish.yml)，定义见 [publish.yml](https://github.com/KouzakiUmi/dsh-google-one/blob/main/.github/workflows/publish.yml)。它仅由 **workflow_dispatch 手动触发**：推送 `main` 或创建 tag 本身不会发布。

流程：

1. 核对版本、锁文件、变更范围、文档与测试；确保目标版本未发布。
2. 提交并推送到目标分支，确认远端 SHA 与已验证内容一致。
3. 手动在与包版本同名的 `v<version>` 标签运行工作流。任务在 GitHub-hosted Ubuntu / Node 24 校验标签与版本一致，执行 `npm ci --ignore-scripts`、`npm run check`，并通过 `npm pack --dry-run --ignore-scripts --json | node scripts/check-npm-pack.mjs` 校验打包清单，再 `npm publish --provenance --access public`。
4. 观察这一次运行的 SHA、检查结果与 publish 步骤。失败时先判断是否已经产生远端副作用，不盲目重跑同一版本。
5. 在 registry 核对版本、dist-tag、tarball、仓库来源和 provenance；仅 workflow 返回成功还不足以宣称用户已装上该版本。

只读核对示例：

```console
npm view dsh-google-one version dist-tags --json
npm view dsh-google-one@0.1.24 version gitHead dist --json
```

发布使用 npm trusted publishing 的 GitHub Actions OIDC，工作流声明 `id-token: write`。npm 上必须已有与仓库 / 工作流匹配的 trusted publisher 授权。GitHub Release 单独创建并指向同一个版本提交；工作流不安装或更新本机 Profile。

## 文档来源与已知覆盖缺口

- [DSH 插件安装](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish#install-into-a-profile)与 [Desktop README](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md)：公共 CLI 与桌面管理所有权；本次通过 Context7 检索，对照项目声明。公开主线不是已安装旧版本的保证。
- [Vertex AI 认证](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth)与 [ADC 文件格式](https://cloud.google.com/docs/authentication/application-default-credentials)：`vertexServiceAccountKey` 与 ADC 查找链的行为按 Google 库的顺序对齐；`gcloud auth application-default print-access-token` 的输出只按 token 形态校验，不解析其它结构。
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)：本次 Context7 的 npm CLI 资料与官方页面交叉核对。`npm trust` 配置命令的版本门槛不同于既有工作流发布，不混淆这两者。
- 新子代理使用 Google 公开的 ACP stdio 接口。旧版的额度、特定模型目录与凭据文件格式只作为历史证据。[官方 ACP 文档](https://antigravity.google/docs/cli/acp) · [Google 补充条款 §6](https://antigravity.google/terms)

文档查证、静态检查、隔离测试、打包核查、真实调用和部署验收各自独立，不能互相代替。
