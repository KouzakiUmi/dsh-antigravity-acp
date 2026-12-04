# 在 DSH 中使用 Google Colab

需要在 Colab 上运行一个分析、训练或绘图任务时，可以让 DSH 的父 Agent 查看可用运行时，在你指定的会话里执行 Python，再把 Notebook 或结果文件带回对话。每次执行都沿用该会话的内核，前一次创建的变量和文件可能影响下一次。Compute Units 由当前 Colab 账号承担。

## 准备 Host

1. 在运行 DSH Host 的环境中安装 **Google Colab CLI 0.8.0**。例如使用 `uv tool install google-colab-cli==0.8.0`。Host 与 CLI 需要共享同一个本地工作区、临时目录和操作系统用户。官方支持 Linux 和 macOS。[CLI 安装及平台说明](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/README.md#installation)
2. 由该系统用户预先配置能使用 Colab 的 Google Application Default Credentials（ADC）。插件对每次 CLI 调用固定使用 `--auth=adc`。账号选择、登录和授予 Colab 授权范围都在插件之外完成。CLI 可能自行刷新凭据和运行时代理令牌，并维护本地会话状态。[官方 CLI 鉴权参数](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/README.md#global-options)
3. 在 DSH 的「插件」页启用本包的 **Google Colab**（`google-one-colab`）组件，并让父 Agent 可以使用对应工具。Host 必须提供工具和子进程服务。执行代码、管理运行时或访问文件还需要交互式审批。Notebook 和下载文件需要 DSH 附件服务。
4. 在**组件行配置**中选定 CLI 和目标会话。`executable` 留空会在 Host 的 PATH 中查找已安装的程序，显式设置时填写绝对路径。若尚不知道会话名，先将 `session` 留空并查询。启用组件本身不会分配 VM。

```yaml
session: notebook-lab
executionTimeoutSeconds: 120
idleTimeoutSeconds: 90
```

## 发现并选定运行时

可以在 DSH 中说：“列出我的 Colab 运行时和剩余 Compute Units。”两种查询都无参数。

| 工具 | 结果怎么读 |
|---|---|
| `colab_sessions` | `sessions` 给出可选的本地会话名、硬件、内存规格和运行时类别。后端仍活动但没有可用本地名称的分配只计入 `unnamedAssignments`。CLI 在查询时会同步后端并清理过期的本地记录。 |
| `colab_usage` | `balanceCu` 是账号余额，`rateCuPerHour` 是账号当前每小时消耗率，`activeAssignments` 是活动分配数。没有可靠数值时返回 `null`；CLI 明确报告的零会保留。 |

把列表里要使用的精确名称填入组件的 `session`，保存配置。名称须为 1–64 个 ASCII 字母、数字、下划线或连字符，并以字母或数字开头。执行、文件和生命周期工具始终使用这个配置值。模型不能在单次任务中覆盖它。若要新建，先在组件行填写一个尚未使用的名称。

选定后可调用 `colab_status {}`。返回的 `state` 为 `idle`、`busy` 或 `not-listed`。`busy` 和 `idle` 来自 CLI 的活动记录；若需要判断训练是否已结束，应结合执行结果与已生成的产物。列表只报告 CLI 能确认的分配，不能用空列表验证 ADC。[官方会话发现与状态实现](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/src/colab_cli/commands/session.py#L261-L323)

## 执行并带回结果

例如，把数据集上传到已选运行时，运行工作区里的报告 Notebook，然后取回结果。以下为父 Agent 的工具调用示例，文件路径请替换为项目实际路径。

| 步骤 | 工具和参数示例 | 结果 |
|---|---|---|
| 上传数据 | `colab_upload {"workspacePath":"data/sample.csv","remotePath":"/content/sample.csv"}` | 经一次性批准后上传一个本地文件。审批显示源、目标及可能覆盖已存在目标。 |
| 执行报告 | `colab_execute {"notebook":"notebooks/report.ipynb"}` | 经批准执行清除旧输出的私有副本，将输出 Notebook 和 CLI 最后保存的 PNG/JPEG（若有）作为附件返回。工作区原文件保留。 |
| 查看文件 | `colab_list_files {"remotePath":"/content"}` | 经批准列出名称与目录标记，可省略路径。最多 256 项，超出显示范围或截断时 `truncated` 为 `true`。 |
| 取回结果 | `colab_download {"remotePath":"/content/results.csv"}` | 经批准把单个文件作为 DSH 附件返回。工具在内核中运行固定程序取得稳定快照，校验传输长度和 SHA-256，再清理临时副本。下载也可能消耗计算单元。 |

执行也支持 `colab_execute {"script":"scripts/train.py"}` 和 `colab_execute {"code":"print(6 * 7)"}`。每次从 `notebook`、`script`、`code` 中选择一项。脚本和内联 Python 上限都是 32 KiB，工作区脚本须为 UTF-8；Notebook 须为带有可执行代码的 v4 文件，输入上限 2 MiB。工作区路径须相对当前 DSH 会话工作目录，不接受跳出目录、符号链接、junction 或硬链接。文件工具以 `/content` 为远端根目录，上传、下载和每件返回附件的上限均为 8 MiB。[官方 CLI 文件命令](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/README.md#file-operations)

代码在远端运行，也可以读取该运行时已经拥有的文件和访问权限。DSH 会话可以保存工具参数、审批与结果，官方 CLI 会写执行历史。输出 Notebook 可以包含原始输出或 Python 异常回溯。请只发送适合进入这些记录的代码和数据。

### 判断是否跑完

- `completed` 表示观察到本次执行的完成信号。为了验证无输出的 Notebook 单元，插件在私有副本末尾附加一个校验单元，核对它的输出后，在返回的附件中移除该单元。
- `python-error` 表示观察到 Python 异常。`failedCell` 是首个报错单元在原 Notebook 中的位置，从 1 起计，包括 Markdown 单元。`errorType` 仅显示可识别的 Python 内建异常类型，其他类型显示为 `PythonError`。
- `unverified` 表示缺少足够的完成依据，例如只拿到部分 Notebook。`artifactIssue: true` 表示产物缺失、校验或保存失败。请分别查看执行状态和附件状态。内联 Python 与脚本返回有大小限制的标准输出尾部，截断时标记 `truncated`。

CLI 有时会在失败退出前写出部分 Notebook。确认本地进程已退出后，插件会核对产物里的原始单元类型、顺序和源码。能恢复附件时，结果附上非零的 `cliExitCode`，并按观察到的证据报告 `python-error` 或 `unverified`；没有可验证的 Notebook 时提示检查运行时与 ADC。

组件每次接受一项工具调用。执行默认最多在本地等待 120 秒，另向 CLI 传入 90 秒的内核消息空闲时限。两项配置以秒为单位，本地等待可设 15–43,200，空闲可设 1–43,200；实际传给 CLI 的空闲时限至多等于本地等待时限。长训练可在开始前调高对应配置。取消或超时会终止本地 CLI，远端内核可能仍在继续。先核对运行时和结果文件，避免重复提交。若提示本地进程退出未获确认，先检查原进程，再重新加载组件。

## 管理运行时与费用

`colab_runtime` 始终作用于已配置的 `session`。每次创建、重启内核或停止都单独请求一次性批准。CLI 0.8.0 按本地会话名解析目标，操作期间应避免在其他客户端重新绑定同名运行时。[官方 CLI 生命周期实现](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/src/colab_cli/commands/session.py)

| 需要的操作 | 工具参数示例 | 对数据和费用的影响 |
|---|---|---|
| 创建 | `{"action":"create","accelerator":"T4"}` | 默认 CPU，可选 T4、L4、G4、A100、H100、V5E1 或 V6E1，实际分配取决于权益和容量。受支持的配置可加 `"highMemory":true`。创建后可能持续消耗 Compute Units。 |
| 重启内核 | `{"action":"restart-kernel"}` | 中断运行中的代码并清空内存变量。VM 继续分配，可能继续计费。 |
| 停止并释放 | `{"action":"stop"}` | 结束整个 VM，运行时本地文件可能丢失。先取回需要的文件或 Notebook。 |

同名运行时已存在时，创建返回 `already-present` 并给出现有规格。停止或重启找不到已配置会话时返回 `not-listed`。变更后插件会再次核对 CLI 分配清单。若创建返回结果不明，可能已经分配了 VM；组件会阻止直接重复分配。先核对账号的活动分配与费用，在确认原 VM 状态后再决定是否重新启用组件并提交新请求。关闭 DSH 组件不会替用户释放已分配的 VM。

## 验证范围

2026-12-05 在 Windows 的独立临时环境运行了官方 Python 分发的 `colab.exe`。版本命令返回 `0.8.0`，会话、执行、文件和用量等 11 个子命令的帮助与实现使用的参数一致。此检查只运行版本和帮助命令。Linux、macOS 上带真实 ADC 的 VM 创建、计费、执行、文件传输与释放仍需实机验收。Google 官方列出的支持平台以其 README 为准。[上游平台说明](https://github.com/googlecolab/google-colab-cli/blob/v0.8.0/README.md#colab-cli) · [本包开发与验证](development.md)

文件工具另用官方 0.8.0 的命令行参数解析器和 `ContentsClient` 做了离线往返测试。运行时目录由本地临时目录模拟，网络关闭。包含 CRLF 的中文文本、二进制、Notebook 原文和空文件经过上传、下载后均逐字节相同。超过 8 MiB 的文件在下载前被拒绝，测试结束时没有残留传输快照。这项测试未连接 Colab VM。
