<div align="center">

# Google One for DSH

在 DSH 模型选择器中使用 AI Studio 或 Vertex AI。需要 Google 的编码 Agent 时，可把一项工作委派给本机 Antigravity；运行 Notebook 可启用 Colab 工具。

[![npm](https://img.shields.io/npm/v/dsh-google-one?color=3b82f6&label=npm)](https://www.npmjs.com/package/dsh-google-one)
[![license](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.19-64748b)](#兼容性与验证范围)

[快速开始](#快速开始) · [选择接入方式](#选择接入方式) · [配置参考](docs/configuration.md) · [更新记录](docs/changelog.md)

</div>

---

**Antigravity 通过独立子代理接收任务。** Google 补充条款第 6 条明确允许经受支持的接口把原版 Antigravity 作为另一个 Agent 的工具或子代理，并禁止在官方运行时外直接使用订阅凭据、将其充作外部推理后端或跨用户共享个人权益。用户在终端自行打开 `agy` 登录。DSH 将完整任务交给官方 `agy acp`，由它调用工具、决定下一步并返回结果。0.1.0 移除的模型 provider、OAuth 反代与私有额度查询均属旧实现。[Google 补充条款 §6](https://antigravity.google/terms) · [Antigravity 子代理使用说明](docs/antigravity.md)

## 快速开始

```console
dsh plugin --profile web add dsh-google-one
```

`web` 是示例 Profile，请替换为实际目标。**DSH NEXT Desktop 使用目标桌面壳提供的 DSH Desktop CLI**；不要用独立 npm 公共 CLI 管理保留的 `desktop` Profile。[安装与更新说明](docs/reference.md#安装与更新)

1. **安装并启用**：按部署方式重载或重启，让 Host 与 Client 一起生效；只刷新页面不保证 Host 已升级。
2. **打开「设置 → AI Studio」或「设置 → Vertex AI」填凭据**：AI Studio 填 Gemini API key（经宿主凭据接缝按引用名保存，设置里只留引用名）；Vertex AI 填项目、区域，按需填入服务账号密钥文件路径，留空则走 ADC 查找链。两者都默认关闭，保存开关即注册对应路由。
3. **拉取模型、选择模型，开始对话**：在设置页点「拉取模型」把候选合并进草稿并保存，然后在 DSH 模型选择器里按 `AI Studio` 或 `Vertex AI` 选原始 Google 模型 ID。旧会话不必重选。工具调用继续走 DSH 的校验、审批与执行。

### 首次委派给 Antigravity

Antigravity 子代理从源码提交 `1c9e46c` 加入。已发布的 npm `0.1.5` 早于此提交。要试用主分支，可在干净检出中依次运行 `npm ci --ignore-scripts`、`npm run check`、`npm pack`，再用目标 DSH 的插件管理入口安装生成的 tarball。[本地产物安装](docs/reference.md#本地产物)

在你一人独占的本机 DSH 中，前往「插件 → Antigravity ACP」，启用组件并设 `singleUser: true`。随后可以在父对话中说“把这个测试失败的原因交给 Antigravity 调查”。首次缺少程序会自动下载安装原版 CLI。若收到未认证提示，用运行 DSH 的同一系统用户在终端打开 `agy` 登录，然后重新委派。已有官方 OAR 的部署可将工具别名映射到同一提供方。[首次使用](docs/antigravity.md#首次使用) · [OAR 接入](docs/antigravity.md#通过官方-oar-工具委派) · [合规依据与旧版差异](docs/antigravity.md#合规依据与旧版差异)

## 选择接入方式

| 接入 | 从哪里开启 | 使用的账号或凭据 |
|---|---|---|
| **Google AI Studio** | 设置 → AI Studio | Gemini API key；此 Host 的用量和限流单独显示，项目总量见 AI Studio 看板 |
| **Vertex AI** | 设置 → Vertex AI | 项目、区域可继承宿主环境变量；用 ADC 或服务账号密钥拉取 Gemini 模型，支持文本流式和工具回填 |
| **Google Colab** | 插件 → Google Colab | [官方 Colab CLI 与已有 ADC](docs/colab.md)；可查 Compute Units，经审批在指定的现有运行时执行 Python / Notebook |
| **Antigravity 子代理** | 插件 → Antigravity ACP | 独占用户的官方 CLI 登录；父对话可委派任务或请求刷新订阅额度。支持独立工具与 OAR 委派。 |

AI Studio 与 Vertex AI 可以同时开启。Antigravity 和 Colab 在插件页独立启停，默认均关闭。

## 它如何工作

```mermaid
flowchart LR
    D[DSH 对话] --> A[本插件 LlmAdapter]
    A -->|HTTPS · Gemini REST| S[Google AI Studio]
    A -->|HTTPS · Vertex AI REST| V[Vertex AI]
    A -->|工具调用| T[DSH 校验 / 审批 / 执行]
    T -->|工具结果回填同一请求| A
    D -->|委派完整任务| C[Antigravity 子代理]
    C -->|ACP stdio| G[官方 agy]
    G -->|任务结果| D
```

AI Studio 与 Vertex AI 两条 HTTP 路由共用 `proxyUrl` / `proxyBypass`。它们分别使用 Gemini API key 所属项目和 Vertex AI 项目的配额与计费。委派给 Antigravity 的任务使用官方 CLI 当前登录身份的权益。

## 使用前，先知道这些边界

| 边界 | 当前行为 |
|---|---|
| 工具与权限 | Gemini API 对话的工具由 DSH 校验和执行。Antigravity 使用官方 Agent 自身的工具与权限规则；CLI 发出的单次授权请求交给 DSH 用户处理。 |
| 凭据材料 | AI Studio key 经宿主 `credentials` 接缝按引用名解析，不进设置明文 / 日志 / URL；Vertex 服务账号密钥只存路径，密钥内容不进设置 / 日志，token 只留在内存。 |
| 模型参数 | AI Studio 与 Vertex AI 走标准 `generationConfig`；逐模型默认值经 `modelOverrides` 配置，单次会话请求传入的值优先。 |
| 数据可信度 | 缓存、失败、缺字段和未知分别标记；用量是上游返回的快照数据，不是计费数据。 |
| 版本与测试 | 宽 peer 范围是安装条件，不是全部 Core / 平台版本实机兼容证明；隔离测试不替代真实账号与 GUI 验收。 |

## 兼容性与验证范围

| 项目 | 当前声明 / 证据 |
|---|---|
| Node.js | `>=22.19` |
| 当前源码的 DSH Core peer 范围 | `>=0.2.2-rc.1 <0.2.2-rc.3 \|\| >=0.2.2-rc.5 <0.2.3-0 \|\| >=0.2.3-alpha.3 <0.2.4-0`；运行期使用宿主的 LLM、子进程、Typert、附件和凭据模块 |
| Cordis peer 范围 | `~4.1.0 \|\| ~4.2.0-alpha.2` |
| 开发契约基准 | DSH Core **0.2.3-alpha.3**、Cordis **4.2.0-alpha.2**（DSH NEXT 2.0.25-next 内置） |
| 上游协议 | AI Studio `generativelanguage.googleapis.com/v1beta`、Vertex AI `aiplatform.googleapis.com` REST v1。Antigravity 委派使用本机 `agy acp` 的 ACP v1 stdio 接口，手动查询订阅额度使用 CLI 1.5.22+ 的 `agy usage --json`。 |
| 待实机验收 | Antigravity 真实账号与桌面权限交互、完整 Desktop GUI、Colab 账号余额和 Notebook 执行。已有 AI Studio 上游验证见[技术记录](docs/aistudio-provider-design.md#11-真实-key-探针核实结论2026-11-27)。 |

插件复用宿主的核心模块，不私装固定的旧版本。附件和凭据**服务**仍按功能使用：没有附件服务时可文本聊天，没有凭据服务时 AI Studio 无法读取 API key。[完整声明与验证方法](docs/development.md)

## 文档导航

| 你想做什么 | 文档 |
|---|---|
| 安装、连接、拉取模型或排查错误 | [使用与技术参考](docs/reference.md) |
| 调整代理、模型映射或各路由开关 | [完整配置与环境变量](docs/configuration.md) |
| 委派 Antigravity 任务、配置 OAR 或排查登录 | [Antigravity 子代理](docs/antigravity.md) |
| 启用 Colab、查询 Compute Units 或运行 Notebook | [Colab 工具使用说明](docs/colab.md) |
| 查看各版本更新、迁移注意与剩余限制 | [更新记录](docs/changelog.md) |
| 构建、测试、打包或维护 npm 发布流程 | [开发、验证与发布](docs/development.md) |

## 许可与反馈

本插件采用 [MIT License](LICENSE)。Colab CLI 和 Antigravity CLI 均从各自发行渠道独立获取。

遇到问题请[提交 Issue](https://github.com/KouzakiUmi/dsh-google-one/issues)，附插件版本、**实际 DSH Core 版本**、操作系统、操作步骤和已脱敏错误码。不要附 API key、token、Cookie、完整 OAuth URL、代理密码或凭据文件。
