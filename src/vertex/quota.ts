
const SERVICE_USAGE = 'https://serviceusage.googleapis.com/v1beta1'
const MONITORING = 'https://monitoring.googleapis.com/v3'
const SERVICE = 'aiplatform.googleapis.com'
const MONITORED_METRICS = [
  'aiplatform.googleapis.com/generate_content_requests_per_minute_per_project_per_base_model',
  'aiplatform.googleapis.com/generate_content_input_tokens_per_minute_per_base_model',
]

export interface VertexQuotaLimit {
  value: number
  dimensions?: Record<string, string>
}
export interface VertexQuotaMetric {
  metric: string
  displayName: string
  unit: string
  limits: VertexQuotaLimit[]
}
export interface VertexQuotaUsagePoint {
  metric: string
  dimensions: Record<string, string>
  value: number
  endTime: string
}
export interface VertexQuotaSnapshot {
  status: 'ok'
  fetchedAt: string
  metrics: VertexQuotaMetric[]
  usage: VertexQuotaUsagePoint[]
  monitoringMessage?: string
}
export interface VertexQuotaRequest {
  project: string
  location: string
  models?: string[]
}
export type VertexQuotaResult = VertexQuotaSnapshot | { status: 'error'; message: string }

function metricsForLocation(location: string): string[] {
  const global = [
    'global_generate_content_requests_per_minute_per_project_per_base_model',
    'global_generate_content_input_tokens_per_minute_per_base_model',
    'global_generate_content_output_tokens_per_minute_per_base_model',
    'global_online_prediction_requests_per_base_model',
    'global_online_prediction_input_tokens_per_minute_per_base_model',
    'global_online_prediction_output_tokens_per_minute_per_base_model',
  ]
  const us = [
    'us_multi_region_online_prediction_requests_per_base_model',
    'us_multi_region_online_prediction_input_tokens_per_minute_per_base_model',
    'us_multi_region_online_prediction_output_tokens_per_minute_per_base_model',
  ]
  const eu = [
    'eu_multi_region_online_prediction_requests_per_base_model',
    'eu_multi_region_online_prediction_input_tokens_per_minute_per_base_model',
    'eu_multi_region_online_prediction_output_tokens_per_minute_per_base_model',
  ]
  const regional = [
    'generate_content_requests_per_minute_per_project_per_base_model',
    'generate_content_input_tokens_per_minute_per_base_model',
    'generate_content_output_tokens_per_minute_per_base_model',
    'online_prediction_requests_per_base_model',
    'online_prediction_input_tokens_per_minute_per_base_model',
    'online_prediction_output_tokens_per_minute_per_base_model',
  ]
  if (location === 'global') return [...global]
  if (location === 'us') return [...global.slice(0, 3), ...us]
  if (location === 'eu') return [...global.slice(0, 3), ...eu]
  return [...regional]
}

/** 归一化模型 ID：去掉非计费维度的后缀（qcd / latest / preview / ga / exp 等）。 */
function normalizeModel(value: string): string {
  return value.toLowerCase().replace(/-(qcd|latest|preview|experimental|exp|ga)(?=-|$)/gu, '').replace(/-+/gu, '-')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function limitValue(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

async function getJson(url: string, token: string, signal: AbortSignal, fetcher: typeof fetch, project: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  const response = await fetcher(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'x-goog-user-project': project, ...headers }, signal, redirect: 'error' })
  const text = await response.text()
  let body: unknown
  try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, body }
}

function parseMetric(body: unknown, metricName: string, models: string[] | undefined): VertexQuotaMetric | undefined {
  if (!isRecord(body)) return undefined
  const limitsRaw = body.consumerQuotaLimits
  if (!Array.isArray(limitsRaw)) return undefined
  const wanted = models === undefined ? undefined : new Set(models.map(normalizeModel))
  const limits: VertexQuotaLimit[] = []
  for (const limit of limitsRaw) {
    if (!isRecord(limit) || !Array.isArray(limit.quotaBuckets)) continue
    for (const bucket of limit.quotaBuckets) {
      if (!isRecord(bucket)) continue
      const raw = limitValue(bucket.effectiveLimit ?? bucket.defaultLimit)
      if (raw === undefined || raw < 0 || (bucket.effectiveLimit === '-1' && bucket.defaultLimit === '-1')) continue
      const dimensions = isRecord(bucket.dimensions)
        ? Object.fromEntries(Object.entries(bucket.dimensions).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        : undefined
      if (wanted !== undefined && dimensions !== undefined) {
        const base = dimensions.base_model ?? dimensions.base_model_id_and_resolution
        if (base !== undefined && ![...wanted].some(model => model === normalizeModel(base))) continue
      }
      limits.push({ value: raw, ...(dimensions === undefined || Object.keys(dimensions).length === 0 ? {} : { dimensions }) })
      if (limits.length >= 40) break
    }
    if (limits.length >= 40) break
  }
  return {
    metric: metricName,
    displayName: typeof body.displayName === 'string' ? body.displayName : metricName,
    unit: typeof body.unit === 'string' ? body.unit : typeof (limitsRaw[0] as Record<string, unknown> | undefined)?.unit === 'string'
      ? (limitsRaw[0] as Record<string, unknown>).unit as string
      : '',
    limits,
  }
}

async function fetchUsage(project: string, token: string, signal: AbortSignal, fetcher: typeof fetch): Promise<{ points: VertexQuotaUsagePoint[]; message?: string }> {
  const endTime = new Date()
  const startTime = new Date(endTime.getTime() - 60 * 60_000)
  const points: VertexQuotaUsagePoint[] = []
  const problems: string[] = []
  for (const metric of MONITORED_METRICS) {
    const params = new URLSearchParams({
      filter: `metric.type="${metric}" AND resource.type="aiplatform.googleapis.com/Location"`,
      'interval.startTime': startTime.toISOString(),
      'interval.endTime': endTime.toISOString(),
    })
    let result: { status: number; body: unknown }
    try {
      result = await getJson(`${MONITORING}/projects/${encodeURIComponent(project)}/timeSeries?${params}`, token, signal, fetcher, project)
    } catch (error) {
      if (signal.aborted) throw error
      problems.push('Cloud Monitoring 请求失败。')
      continue
    }
    if (result.status === 200 && isRecord(result.body) && result.body.timeSeries === undefined) continue
    if (result.status === 404) continue // 该指标未导出（多数项目如此），不算错误。
    if (result.status !== 200 || !isRecord(result.body) || !Array.isArray(result.body.timeSeries)) {
      problems.push(`Monitoring ${metric.split('/').pop()} HTTP ${result.status}`)
      continue
    }
    for (const series of result.body.timeSeries) {
      if (!isRecord(series) || !isRecord(series.metric) || !Array.isArray(series.points)) continue
      const labels = series.metric.labels
      const dimensions = isRecord(labels) ? Object.fromEntries(Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}
      const point = series.points.find(item => isRecord(item) && isRecord(item.value))
      if (point === undefined || !isRecord(point.value)) continue
      const raw = point.value.int64Value ?? point.value.doubleValue
      const value = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : undefined
      if (value === undefined || !Number.isFinite(value)) continue
      const interval = isRecord(point.interval) ? point.interval : undefined
      points.push({ metric, dimensions, value, endTime: typeof interval?.endTime === 'string' ? interval.endTime : endTime.toISOString() })
      if (points.length >= 64) return { points }
    }
  }
  return { points, ...(problems.length === 0 ? {} : { message: problems.join('；') }) }
}

/**
 * 读取 Vertex AI 配额（限额）与 Cloud Monitoring 里的配额用量。
 *
 * 限额来自 Service Usage API（v1beta1，v1 对该资源返回 404）；用量来自
 * `serviceruntime.googleapis.com/quota/ratev2/*`，但 Google 只对部分项目/
 * 指标导出，查不到时返回空列表。
 */
export async function fetchVertexQuota(options: {
  project: string
  location: string
  token: string
  signal: AbortSignal
  fetch: typeof fetch
  models?: string[]
}): Promise<VertexQuotaResult> {
  const { project, location, token, signal, models, fetch: fetcher } = options
  const metricNames = metricsForLocation(location)
  const metrics: VertexQuotaMetric[] = []
  const problems: string[] = []
  let denied = 0
  let readable = 0
  await Promise.all(metricNames.map(async (metricName) => {
    const url = `${SERVICE_USAGE}/projects/${encodeURIComponent(project)}/services/${SERVICE}/consumerQuotaMetrics/${encodeURIComponent(metricName)}`
    try {
      const result = await getJson(url, token, signal, fetcher, project)
      if (result.status === 401 || result.status === 403) { denied++; return }
      if (result.status === 404) return // 该指标不存在，不等同于无权限。
      if (result.status !== 200) {
        problems.push(`Service Usage HTTP ${result.status}`)
        return
      }
      readable++
      const parsed = parseMetric(result.body, metricName, models)
      if (parsed !== undefined && parsed.limits.length > 0) metrics.push(parsed)
    } catch (error) {
      if (signal.aborted) throw error
      problems.push('Service Usage 配额请求失败。')
    }
  }))
  if (signal.aborted) return { status: 'error', message: '配额读取已取消。' }
  if (readable === 0 && denied > 0) {
    return { status: 'error', message: 'Service Usage 拒绝读取配额（401/403），请检查凭据与项目权限。' }
  }
  if (readable === 0 && problems.length > 0) return { status: 'error', message: 'Service Usage 配额读取失败，请重试。' }
  if (denied > 0) problems.push('Service Usage 的部分配额指标无权读取（401/403）。')
  let usage: { points: VertexQuotaUsagePoint[]; message?: string }
  try {
    usage = await fetchUsage(project, token, signal, fetcher)
  } catch (error) {
    if (signal.aborted) return { status: 'error', message: '配额读取已取消。' }
    usage = { points: [], message: 'Cloud Monitoring 请求失败。' }
  }
  const message = [...problems, usage.message].filter(Boolean).join('；')
  return {
    status: 'ok',
    fetchedAt: new Date().toISOString(),
    metrics: metrics.sort((a, b) => a.metric.localeCompare(b.metric)),
    usage: usage.points,
    ...(message === '' ? {} : { monitoringMessage: message.slice(0, 300) }),
  }
}
