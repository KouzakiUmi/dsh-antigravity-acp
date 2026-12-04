import { vertexCredentialErrorMessage, type VertexAuthStatus } from './adc.js'
import { VERTEX_AUTH_MODES } from '../settings.js'
import type { Context } from '@deepseek-ai/cordis'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import { isVertexPublisherModel } from './endpoints.js'
import type { VertexPricingResult } from './pricing.js'
import type { VertexQuotaRequest, VertexQuotaResult } from './quota.js'
import type { VertexUsageResult } from './usage.js'

const PACKAGE_NAME = 'dsh-google-one'
export const AGY_VERTEX_SERVICE = 'agyVertex'

interface VertexCatalog {
  models(): Promise<readonly string[]>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    antigravityVertexCatalog?: VertexCatalog
  }
}

type Result = { status: 'ok'; ids: string[] } | { status: 'error'; message: string }
interface SavedScope { project: string; location: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type AgYVertexUsageResult = VertexUsageResult
export type AgYVertexQuotaResult = VertexQuotaResult
export type AgYVertexPricingResult = VertexPricingResult

function parseEmptyRequest(value: unknown): Record<string, never> {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) throw new TypeError('Invalid request')
  return {}
}

function parsePricingRequest(value: unknown): { refresh?: boolean } {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) throw new TypeError('Invalid AgYVertexPricingRequest')
  if (value.refresh !== undefined && typeof value.refresh !== 'boolean') throw new TypeError('Invalid AgYVertexPricingRequest.refresh')
  return { ...(value.refresh === undefined ? {} : { refresh: value.refresh }) }
}

function parseAuthRequest(value: unknown): { verify: boolean } {
  if (!isRecord(value) || Object.keys(value).length !== 1 || typeof value.verify !== 'boolean') throw new TypeError('Invalid AgYVertexAuthRequest')
  return { verify: value.verify }
}

function parseAuthResult(value: unknown): VertexAuthStatus {
  if (!isRecord(value) || !VERTEX_AUTH_MODES.some(mode => mode === value.mode)
    || !['service-account', 'environment', 'adc-file', 'gcloud'].includes(String(value.source))
    || !['selected', 'verified', 'error'].includes(String(value.state))
    || typeof value.project !== 'string' || value.project.length > 128 || typeof value.location !== 'string' || value.location.length > 128
    || (value.message !== undefined && (typeof value.message !== 'string' || value.message.length > 300))
    || Object.keys(value).some(key => !['mode','source','state','project','location','message'].includes(key))) throw new TypeError('Invalid AgYVertexAuthResult')
  return value as unknown as VertexAuthStatus
}

function parseQuotaRequest(value: unknown): VertexQuotaRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid AgYVertexQuotaRequest')
  const record = value as Record<string, unknown>
  const scope = parseScope(record.scope)
  let models: string[] | undefined
  if (record.models !== undefined) {
    if (!Array.isArray(record.models) || record.models.length > 256 || !record.models.every(item => typeof item === 'string' && item.length > 0 && item.length <= 128)) throw new TypeError('Invalid AgYVertexQuotaRequest.models')
    models = record.models as string[]
  }
  return { ...scope, ...(models === undefined ? {} : { models }) }
}

function parseScope(value: unknown): SavedScope {
  if (!value || typeof value !== 'object' || !('project' in value) || !('location' in value)
    || typeof value.project !== 'string' || typeof value.location !== 'string'
    || value.project.length > 128 || value.location.length > 128) throw new TypeError('Invalid AgYVertexModelsRequest')
  return { project: value.project.trim(), location: value.location.trim() }
}

function parseResult(value: unknown): Result {
  if (value !== null && typeof value === 'object' && 'status' in value) {
    if (value.status === 'ok' && 'ids' in value && Array.isArray(value.ids) && value.ids.length <= 512
      && value.ids.every(id => typeof id === 'string' && isVertexPublisherModel(id))) return { status: 'ok', ids: [...new Set(value.ids as string[])] }
    if (value.status === 'error' && 'message' in value && typeof value.message === 'string' && value.message.length <= 300) {
      return { status: 'error', message: value.message }
    }
  }
  throw new TypeError('Invalid AgYVertexModelsResult')
}

function parseUsageResult(value: unknown): VertexUsageResult {
  const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
  const counts = (x: unknown): boolean => isRecord(x) && count(x.requests) && count(x.inputTokens) && count(x.outputTokens)
    && count(x.reasoningTokens) && count(x.totalTokens) && count(x.reportedRequests) && x.reportedRequests <= x.requests
  const model = (x: unknown): boolean => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/u.test(x)
  const invalid = () => new TypeError('Invalid AgYVertexUsageResult')
  if (!isRecord(value)) throw invalid()
  if (value.status === 'unconfigured' || value.status === 'error') return { status: value.status }
  if (value.status !== 'ok' || typeof value.pacificDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value.pacificDay)
    || typeof value.since !== 'string' || !Number.isFinite(Date.parse(value.since)) || !counts(value.minute) || !counts(value.today)
    || !Array.isArray(value.models) || value.models.length > 130
    || !value.models.every(x => isRecord(x) && model(x.model) && counts(x.minute) && counts(x.today))) throw invalid()
  const last = value.last429
  if (last !== undefined && (!isRecord(last) || !model(last.model) || typeof last.at !== 'string' || !Number.isFinite(Date.parse(last.at))
    || (last.source !== 'http' && last.source !== 'sse')
    || (last.retryAfterMs !== undefined && !count(last.retryAfterMs))
    || (last.quotaMetric !== undefined && typeof last.quotaMetric !== 'string')
    || (last.quotaId !== undefined && typeof last.quotaId !== 'string')
    || (last.quotaValue !== undefined && typeof last.quotaValue !== 'string'))) throw invalid()
  return value as VertexUsageResult
}

function parseQuotaResult(value: unknown): VertexQuotaResult {
  const invalid = () => new TypeError('Invalid AgYVertexQuotaResult')
  if (!isRecord(value)) throw invalid()
  if (value.status === 'error') {
    if (typeof value.message !== 'string' || value.message.length > 500) throw invalid()
    return { status: 'error', message: value.message }
  }
  if (value.status !== 'ok' || typeof value.fetchedAt !== 'string' || !Number.isFinite(Date.parse(value.fetchedAt))
    || !Array.isArray(value.metrics) || value.metrics.length > 32 || !Array.isArray(value.usage) || value.usage.length > 128) throw invalid()
  for (const metric of value.metrics) {
    if (!isRecord(metric) || typeof metric.metric !== 'string' || typeof metric.displayName !== 'string' || typeof metric.unit !== 'string'
      || !Array.isArray(metric.limits) || metric.limits.length > 40
      || !metric.limits.every(limit => isRecord(limit) && typeof limit.value === 'number' && Number.isFinite(limit.value) && limit.value >= 0
        && (limit.dimensions === undefined || isRecord(limit.dimensions) && Object.entries(limit.dimensions).every(([key, dim]) => typeof key === 'string' && typeof dim === 'string')))) throw invalid()
  }
  for (const point of value.usage) {
    if (!isRecord(point) || typeof point.metric !== 'string' || typeof point.value !== 'number' || !Number.isFinite(point.value)
      || typeof point.endTime !== 'string' || !Number.isFinite(Date.parse(point.endTime)) || !isRecord(point.dimensions)
      || !Object.values(point.dimensions).every(dim => typeof dim === 'string')
      || (point.location !== undefined && (typeof point.location !== 'string' || !/^[a-z0-9-]{1,100}$/u.test(point.location)))) throw invalid()
  }
  if (value.monitoringMessage !== undefined && typeof value.monitoringMessage !== 'string') throw invalid()
  return value as VertexQuotaResult
}

function parsePricingResult(value: unknown): VertexPricingResult {
  const invalid = () => new TypeError('Invalid AgYVertexPricingResult')
  if (!isRecord(value)) throw invalid()
  if (value.status === 'error') {
    if (typeof value.message !== 'string' || value.message.length > 500) throw invalid()
    return { status: 'error', message: value.message }
  }
  if (value.status !== 'ok' || typeof value.fetchedAt !== 'string' || !Number.isFinite(Date.parse(value.fetchedAt))
    || typeof value.currency !== 'string' || value.currency.length > 8 || (value.source !== 'catalog' && value.source !== 'cache')
    || !isRecord(value.models)) throw invalid()
  for (const [key, pricing] of Object.entries(value.models)) {
    if (key.length > 300 || !isRecord(pricing) || typeof pricing.inputPerMillion !== 'number' || !Number.isFinite(pricing.inputPerMillion)
      || typeof pricing.outputPerMillion !== 'number' || !Number.isFinite(pricing.outputPerMillion)) throw invalid()
  }
  return value as VertexPricingResult
}

export const AGY_VERTEX_INVOCATIONS: readonly InvocationDescriptor[] = [{
  id: `${PACKAGE_NAME}#${AGY_VERTEX_SERVICE}/models`, service: AGY_VERTEX_SERVICE, namespace: AGY_VERTEX_SERVICE,
  method: 'models', invocation: { kind: 'direct' }, parameters: [{
    name: 'scope', wire: 'scope', source: 'json',
    codec: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexModelsRequest`, create: () => ({ parse: parseScope }) },
  }],
  result: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexModelsResult`, create: () => ({ parse: parseResult }) },
}, {
  id: `${PACKAGE_NAME}#${AGY_VERTEX_SERVICE}/usage`, service: AGY_VERTEX_SERVICE, namespace: AGY_VERTEX_SERVICE,
  method: 'usage', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexUsageRequest`, create: () => ({ parse: parseEmptyRequest }) } }],
  result: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexUsageResult`, create: () => ({ parse: parseUsageResult }) },
}, {
  id: `${PACKAGE_NAME}#${AGY_VERTEX_SERVICE}/quotas`, service: AGY_VERTEX_SERVICE, namespace: AGY_VERTEX_SERVICE,
  method: 'quotas', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexQuotaRequest`, create: () => ({ parse: parseQuotaRequest }) } }],
  result: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexQuotaResult`, create: () => ({ parse: parseQuotaResult }) },
}, {
  id: `${PACKAGE_NAME}#${AGY_VERTEX_SERVICE}/pricing`, service: AGY_VERTEX_SERVICE, namespace: AGY_VERTEX_SERVICE,
  method: 'pricing', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexPricingRequest`, create: () => ({ parse: parsePricingRequest }) } }],
  result: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexPricingResult`, create: () => ({ parse: parsePricingResult }) },
}, {
  id: `${PACKAGE_NAME}#${AGY_VERTEX_SERVICE}/authStatus`, service: AGY_VERTEX_SERVICE, namespace: AGY_VERTEX_SERVICE,
  method: 'authStatus', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexAuthRequest`, create: () => ({ parse: parseAuthRequest }) } }],
  result: { mode: 'strict', typeSymbol: `${PACKAGE_NAME}#AgYVertexAuthResult`, create: () => ({ parse: parseAuthResult }) },
}]

export class AgYVertexService extends TypertRemoteService {
  constructor(ctx: Context, private readonly _options: {
    catalog(): VertexCatalog | undefined
    savedScope(): SavedScope
    usage(): VertexUsageResult
    authStatus(verify: boolean): Promise<VertexAuthStatus>
    quotas(request: VertexQuotaRequest): Promise<VertexQuotaResult>
    pricing(refresh: boolean): Promise<VertexPricingResult>
  }) {
    super(ctx, AGY_VERTEX_SERVICE)
  }

  async usage(): Promise<VertexUsageResult> {
    return this._options.usage()
  }

  async authStatus(request: unknown): Promise<VertexAuthStatus> {
    return parseAuthResult(await this._options.authStatus(parseAuthRequest(request).verify))
  }

  async quotas(request: unknown): Promise<VertexQuotaResult> {
    const parsed = parseQuotaRequest(request)
    const matches = () => {
      const saved = this._options.savedScope()
      return saved.project === parsed.project && saved.location === parsed.location
    }
    const changed = { status: 'error', message: 'Vertex AI 配置已变更，请重新刷新配额。' } as const
    if (!matches()) return changed
    const result = await this._options.quotas(parsed)
    return matches() ? result : changed
  }

  async pricing(request: unknown): Promise<VertexPricingResult> {
    const { refresh } = parsePricingRequest(request)
    return await this._options.pricing(refresh === true)
  }

  async models(expected: SavedScope): Promise<Result> {
    const scope = parseScope(expected)
    const matches = () => {
      const current = this._options.savedScope()
      return current.project === scope.project && current.location === scope.location
    }
    const changed = { status: 'error', message: 'Vertex AI 配置已变更，请重新拉取模型。' } as const
    if (!matches()) return changed
    const catalog = this._options.catalog()
    if (!catalog) return { status: 'error', message: 'Vertex AI 目录服务未就绪，请确认 Vertex AI 组件已启用。' }
    try {
      const ids = await catalog.models()
      return matches() ? parseResult({ status: 'ok', ids }) : changed
    } catch (error) {
      if (!matches()) return changed
      const code = error instanceof LlmError ? error.code : undefined
      const messages = new Map<string, string>(Object.entries({
        AUTH: '无法读取 Vertex AI 目录，请检查 Google Cloud CLI 与应用默认凭据（ADC）。',
        FORBIDDEN: '当前凭据无权读取 Vertex AI 目录，请检查 Vertex AI API 和项目权限（含 serviceusage.services.use）。',
        INVALID_ARGS: '请保存有效的 Vertex AI 项目与区域，或设置宿主环境变量。',
        CANCELLED: 'Vertex AI 配置已变更，请重新拉取模型。',
        NO_ADAPTER: 'Vertex AI 已停用，请先启用并保存。',
        TIMEOUT: '拉取 Vertex AI 模型超时，请重试。',
        REQUEST_LIMIT: 'Vertex AI 目录超出读取限制，请稍后重试。',
        RATE_LIMIT: 'Vertex AI 目录请求过于频繁，请稍后重试。',
        AGY_INVALID_PROXY: 'Vertex AI 的代理配置无效，请检查代理地址。',
      }))
      return { status: 'error', message: vertexCredentialErrorMessage(error) ?? (code === undefined ? undefined : messages.get(code)) ?? '无法拉取 Vertex AI 模型，请检查连接后重试。' }
    }
  }
}
