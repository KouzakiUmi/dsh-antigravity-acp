import type { TokenUsage } from '@deepseek-ai/dsh-llm'

const MINUTE_MS = 60_000
const MODEL_CAP = 130
const pacificDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })

export interface VertexUsageCounts {
  requests: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  /** 收到 usageMetadata 的请求数（其余请求的 token 未知）。 */
  reportedRequests: number
}
export interface VertexRateLimitDetails {
  retryAfterMs?: number
  quotaMetric?: string
  quotaId?: string
  /** 触发 429 的限额值（上游原样返回，通常是配置上限）。 */
  quotaValue?: string
}
export interface VertexRateLimit extends VertexRateLimitDetails {
  at: string
  source: 'http' | 'sse'
  model: string | null
}
export interface VertexUsageRow {
  model: string
  minute: VertexUsageCounts
  today: VertexUsageCounts
}
export interface VertexUsageCost {
  currency: string
  total: number
  models: Array<{ model: string; cost: number }>
  missing: string[]
}
export interface VertexUsageSnapshot {
  status: 'ok'
  /** 统计按太平洋日滚动（与 Google 计费/配额日一致）。 */
  pacificDay: string
  /** 本轮统计起点（Host 进程内首次使用该凭据的时间）。 */
  since: string
  minute: VertexUsageCounts
  today: VertexUsageCounts
  models: VertexUsageRow[]
  last429?: VertexRateLimit
  /** 价格目录已加载时的今日费用估算（非账单）。 */
  cost?: VertexUsageCost
}
export type VertexUsageResult = VertexUsageSnapshot | { status: 'unconfigured' | 'error' }

const counts = (): VertexUsageCounts => ({ requests: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, reportedRequests: 0 })
const safeAdd = (a: number, b: number): number => Math.min(Number.MAX_SAFE_INTEGER, a + b)
const isModel = (value: string | null): value is string => value !== null && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/u.test(value)

function addCounts(target: VertexUsageCounts, usage: TokenUsage): void {
  target.reportedRequests = safeAdd(target.reportedRequests, 1)
  target.inputTokens = safeAdd(target.inputTokens, usage.inputTokens)
  target.outputTokens = safeAdd(target.outputTokens, usage.outputTokens)
  target.reasoningTokens = safeAdd(target.reasoningTokens, usage.reasoningTokens ?? 0)
  target.totalTokens = safeAdd(target.totalTokens, usage.totalTokens ?? usage.inputTokens + usage.outputTokens + (usage.reasoningTokens ?? 0))
}

/**
 * Vertex AI 本地用量：按模型累计请求数与响应里的 `usageMetadata` token。
 *
 * 与 AI Studio 的计量一样只覆盖**本插件进程**发出的请求；Host 重启后归零。
 * 没有可用的服务端用量 API 时（Cloud Monitoring 对多数项目不导出配额用量），
 * 这是估算 token 消耗与费用的最可靠来源。
 */
export class VertexUsageStore {
  private identity = ''
  private epoch = 0
  private sequence = 0
  private day = ''
  private startedAt = 0
  private latest429: VertexRateLimit | undefined
  private today = counts()
  private readonly byModel = new Map<string, VertexUsageCounts>()
  private readonly recent: { id: number; model: string; at: number; usage?: TokenUsage }[] = []
  private readonly inflight = new Map<number, { identity: string; epoch: number; model: string | null; at: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /** 配置（项目/区域/密钥）变化时开启新的统计区间。 */
  activate(identity: string): void {
    if (this.identity === identity) return
    this.identity = identity
    this.epoch += 1
    this.day = ''
    this.startedAt = this.now()
    this.latest429 = undefined
    this.today = counts()
    this.byModel.clear()
    this.recent.length = 0
    this.inflight.clear()
    this.rollDay(this.now())
  }

  /** 在实际发起 HTTP 请求的边界调用：即使响应失败也计一次请求。 */
  start(model: string | null): number | undefined {
    if (!isModel(model)) return undefined
    const now = this.now()
    this.roll(now)
    const id = ++this.sequence
    this.inflight.set(id, { identity: this.identity, epoch: this.epoch, model, at: now })
    this.recent.push({ id, model, at: now })
    this.addRequest(model)
    return id
  }

  reportUsage(attempt: number | undefined, model: string, usage: TokenUsage): void {
    if (attempt === undefined || !isModel(model)) return
    const record = this.inflight.get(attempt)
    if (record === undefined || record.identity !== this.identity || record.epoch !== this.epoch) return
    this.rollDay(this.now())
    addCounts(this.today, usage)
    addCounts(this.modelCounts(model), usage)
    const recent = this.recent.find(item => item.id === attempt)
    if (recent !== undefined) recent.usage = usage
  }

  record429(attempt: number | undefined, source: VertexRateLimit['source'], details: VertexRateLimitDetails): void {
    if (attempt === undefined) return
    const record = this.inflight.get(attempt)
    if (record === undefined || record.identity !== this.identity || record.epoch !== this.epoch) return
    const at = new Date(this.now()).toISOString()
    if (this.latest429 !== undefined && this.latest429.at > at) return
    this.latest429 = { at, source, model: record.model, ...details }
  }

  snapshot(): VertexUsageSnapshot {
    const now = this.now()
    this.roll(now)
    const minute = counts()
    for (const item of this.recent) {
      minute.requests = safeAdd(minute.requests, 1)
      if (item.usage === undefined) continue
      addCounts(minute, item.usage)
    }
    const minuteModels = new Map<string, VertexUsageCounts>()
    for (const item of this.recent) {
      let row = minuteModels.get(item.model)
      if (row === undefined) { row = counts(); minuteModels.set(item.model, row) }
      row.requests = safeAdd(row.requests, 1)
      if (item.usage !== undefined) addCounts(row, item.usage)
    }
    const models: VertexUsageRow[] = [...new Set([...this.byModel.keys(), ...minuteModels.keys()])].map(model => ({
      model,
      minute: minuteModels.get(model) ?? counts(),
      today: { ...(this.byModel.get(model) ?? counts()) },
    })).sort((a, b) => b.today.requests - a.today.requests || b.minute.requests - a.minute.requests || a.model.localeCompare(b.model))
    if (models.length > MODEL_CAP) models.length = MODEL_CAP
    return {
      status: 'ok',
      pacificDay: this.day,
      since: new Date(this.startedAt || this.now()).toISOString(),
      minute,
      today: { ...this.today },
      models,
      ...(this.latest429 === undefined ? {} : { last429: { ...this.latest429 } }),
    }
  }

  private addRequest(model: string): void {
    this.today.requests = safeAdd(this.today.requests, 1)
    this.modelCounts(model).requests = safeAdd(this.modelCounts(model).requests, 1)
  }

  private modelCounts(model: string): VertexUsageCounts {
    let value = this.byModel.get(model)
    if (value === undefined) { value = counts(); this.byModel.set(model, value) }
    return value
  }

  private roll(now: number): void {
    this.rollDay(now)
    while (this.recent.length > 0 && this.recent[0]!.at <= now - MINUTE_MS) this.recent.shift()
  }

  private rollDay(now: number): void {
    const next = pacificDate.format(now)
    if (this.day === next) return
    this.day = next
    this.today = counts()
    this.byModel.clear()
  }
}
