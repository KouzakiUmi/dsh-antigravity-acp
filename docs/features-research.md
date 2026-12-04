# Google 功能接入范围

[返回主页](../README.md) · [配置](configuration.md) · [开发与验证](development.md)

AI Studio 与 Vertex AI 提供可在 DSH 中选择的模型。Antigravity 与 Colab 提供父 Agent 可以调用的工具。各项使用自己的账号或凭据。

| 功能 | 入口 | 身份与范围 |
|---|---|---|
| [Antigravity 子代理](antigravity.md) | 插件 → Antigravity ACP | 用户在独占环境中自行登录官方 CLI，父 Agent 委派完整任务。用户也可请求刷新订阅额度，并逐次批准官方 CLI 的只读查询。 |
| [AI Studio](reference.md#选择-google-服务) | 设置 → AI Studio | 使用独立的 Gemini API key 提供文本模型，显示此 Host 的用量与限流 |
| [Vertex AI](reference.md#vertex-ai-凭据查找链) | 设置 → Vertex AI | 使用指定 Google Cloud 项目、区域和 ADC 或已配置的服务账号密钥提供文本模型 |
| [Google Colab](colab.md) | 插件 → Google Colab | 使用本机官方 Colab CLI 与 ADC，查询 Compute Units 或经审批执行 Notebook |

旧版的 `agy_image_generate` 曾经通过 Antigravity OAuth 代理生成图像，已随该代理在 0.1.0 移除。[版本记录](changelog.md)
