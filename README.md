<div align="center">

# Google One for DSH

**在 DSH 里使用 Google 的 Gemini 模型，工具仍交给 DSH。**

把 Google AI Studio 与 Vertex AI（含服务账号密钥文件）接入同一个 DSH 模型选择器，还可按需启用 Google Colab 工具。

[![npm](https://img.shields.io/npm/v/dsh-google-one?color=3b82f6&label=npm)](https://www.npmjs.com/package/dsh-google-one)
[![license](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.19-64748b)](#兼容性与验证范围)

[快速开始](#快速开始) · [选择接入方式](#选择接入方式) · [配置参考](docs/configuration.md) · [更新记录](docs/changelog.md)

</div>

---

> **ACP 与代理模式已移除**
>
> 0.1.0 起本包不再包含 ACP 模式与代理模式：官方 `agy` 进程、私有 loopback MCP 工具桥、OAuth 反代直连、编排（planner → executor）、附属功能模块与额度药丸均已删除，Host 行只投影设置总线，不注册生成路由、不 spawn 任何进程。
>
> 移除原因是 Google 现行政策把消费级账号（Free / Pro / Ultra）经第三方客户端或反代调用 Antigravity / agy 列为违规：
>
> - **ACP（官方 CLI 经第三方 agent 调用）**：2026-11 起出现 `403 TOS_VIOLATION`，新账号首次请求即被封。来源：[craft-anything #929](https://github.com/storytold/craft-anything/issues/929)、[oh-my-pi #19343](https://github.com/can1357/oh-my-pi/issues/19343)、[Google AI 开发者论坛：Antigravity ACP 使用限制](https://discuss.ai.google.dev/t/a-question-regarding-the-usage-limitations-of-antigravity-acp/202556/3)。
> - **代理（OAuth 反代直连）**：[Google Antigravity 服务条款](https://antigravity.google/terms)禁止此类访问，可暂停或终止 Antigravity 与／或 Gemini CLI 账号。来源：[Magpie #5478](https://github.com/yetone/magpie/issues/5478)、[ITmedia 对 Google Cloud 日本法人的采访](https://www.itmedia.co.jp/aiplus/article/2611/20/2000003353/)。
>
> 现在只剩三条标准 API 路由：**AI Studio**（Gemini API key 直连）、**Vertex AI**（Google ADC 或服务账号密钥文件）、**Google Colab**（工具组件，默认关闭）。

> **0.1.0 · Vertex 服务账号密钥与请求头**：Vertex 生成请求补 `x-goog-user-project` 头，凭据新增 `vertexServiceAccountKey` 服务账号密钥文件路径。[完整更新记录](docs/changelog.md#010--2026-11-30)

## 快速开始

```console
dsh plugin --profile web add dsh-google-one
```

`web` 是示例 Profile，请替换为实际目标。**DSH NEXT Desktop 使用目标桌面壳提供的 DSH Desktop CLI**；不要用独立 npm 公共 CLI 管理保留的 `desktop` Profile。[安装与更新说明](docs/reference.md#安装与更新)

1. **安装并启用**：按部署方式重载或重启，让 Host 与 Client 一起生效；只刷新页面不保证 Host 已升级。
2. **打开「设置 → AI Studio」或「设置 → Vertex AI」填凭据**：AI Studio 填 Gemini API key（经宿主凭据接缝按引用名保存，设置里只留引用名）；Vertex AI 填项目、区域，按需填入服务账号密钥文件路径，留空则走 ADC 查找链。两者都默认关闭，保存开关即注册对应路由。
3. **拉取模型、选择模型，开始对话**：在设置页点「拉取模型」把候选合并进草稿并保存，然后在 DSH 模型选择器里按 `AI Studio` 或 `Vertex AI` 选原始 Google 模型 ID。旧会话不必重选。工具调用继续走 DSH 的校验、审批与执行。

## 选择接入方式

| 接入 | 从哪里开启 | 使用的账号或凭据 |
|---|---|---|
| **Google AI Studio** | 设置 → AI Studio | Gemini API key；此 Host 的用量和限流单独显示，项目总量见 AI Studio 看板 |
| **Vertex AI** | 设置 → Vertex AI | 项目、区域可继承宿主环境变量；用 ADC 或服务账号密钥拉取 Gemini 模型，支持文本流式和工具回填 |
| **Google Colab** | 插件 → Google Colab | [官方 Colab CLI 与已有 ADC](docs/colab.md)；可查 Compute Units，经审批在指定的现有运行时执行 Python / Notebook |

三条路由互不干涉：AI Studio 与 Vertex AI 可同时开启，Colab 随同一个包安装、默认关闭、不注册模型；关闭它只会移除 Colab 工具。

## 它如何工作

```mermaid
flowchart LR
    D[DSH 对话] --> A[本插件 LlmAdapter]
    A -->|HTTPS · Gemini REST| S[Google AI Studio]
    A -->|HTTPS · Vertex AI REST| V[Vertex AI]
    A -->|工具调用| T[DSH 校验 / 审批 / 执行]
    T -->|工具结果回填同一请求| A
```

本包是 **Host + Web Client bundle**：Host 行只把即时配置投影成设置总线，AI Studio / Vertex AI / Colab 三个组件行各自注册自己的路由；Client 提供设置页。两条 HTTP 路由出网共用 `proxyUrl` / `proxyBypass`。

**它是标准 Gemini API 客户端，不是 Antigravity 订阅客户端。** 额度与计费由你填的凭据决定：AI Studio key 走所属 GCP 项目的计费，Vertex AI 走项目与账单账号；两者都与 Antigravity 订阅无关。

## 使用前，先知道这些边界

| 边界 | 当前行为 |
|---|---|
| 工具与权限 | 插件不 spawn 任何进程、不注册 MCP 桥；工具由 DSH 自身执行面校验、审批与执行。 |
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
| 上游协议 | AI Studio `generativelanguage.googleapis.com/v1beta`；Vertex AI `aiplatform.googleapis.com` REST v1 |
| 待实机验收 | 完整 Desktop GUI、真实 Vertex AI 生成、Colab 账号余额和 Notebook 执行。已有 AI Studio 上游验证见[技术记录](docs/aistudio-provider-design.md#11-真实-key-探针核实结论2026-11-27)。 |

插件复用宿主的核心模块，不私装固定的旧版本。附件和凭据**服务**仍按功能使用：没有附件服务时可文本聊天，没有凭据服务时 AI Studio 无法读取 API key。[完整声明与验证方法](docs/development.md)

## 文档导航

| 你想做什么 | 文档 |
|---|---|
| 安装、连接、拉取模型或排查错误 | [使用与技术参考](docs/reference.md) |
| 调整代理、模型映射或各路由开关 | [完整配置与环境变量](docs/configuration.md) |
| 启用 Colab、查询 Compute Units 或运行 Notebook | [Colab 工具使用说明](docs/colab.md) |
| 查看各版本更新、迁移注意与剩余限制 | [更新记录](docs/changelog.md) |
| 构建、测试、打包或维护 npm 发布流程 | [开发、验证与发布](docs/development.md) |

## 许可与反馈

本插件采用 [MIT License](LICENSE)。Colab CLI 独立获取，不随包分发。

遇到问题请[提交 Issue](https://github.com/KouzakiUmi/dsh-google-one/issues)，附插件版本、**实际 DSH Core 版本**、操作系统、操作步骤和已脱敏错误码。不要附 API key、token、Cookie、完整 OAuth URL、代理密码或凭据文件。