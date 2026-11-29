
const SERVICE_USAGE = 'https://serviceusage.googleapis.com/v1beta1'
const MONITORING = 'https://monitoring.googleapis.com/v3'
const SERVICE = 'aiplatform.googleapis.com'
const MONITORED_METRICS = [
  'aiplatform.googleapis.com/generate_content_requests_per_minute_per_project_per_base_model',
  'aiplatform.googleapis.com/generate_content_input_tokens_per_minute_per_base_model',
  'aiplatform.googleapis.com/global_generate_content_requests_per_minute_per_project_per_base_model',
  'aiplatform.googleapis.com/global_generate_content_input_tokens_per_minute_per_base_model',
] as const
const MAX_MONITORING_PAGES = 3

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
  location?: string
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

function latestPoint(series: unknown, metric: string): VertexQuotaUsagePoint | undefined {
  if (!isRecord(series) || !isRecord(series.metric) || !Array.isArray(series.points)) return undefined
  const labels = isRecord(series.metric.labels) ? series.metric.labels : {}
  const dimensions = Object.fromEntries(Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const resource = isRecord(series.resource) && isRecord(series.resource.labels) ? series.resource.labels : {}
  const location = typeof resource.location === 'string' && /^[a-z0-9-]{1,100}$/u.test(resource.location) ? resource.location : undefined
  // The API returns points newest first. Skip malformed points instead of inventing a timestamp.
  for (const point of series.points) {
    if (!isRecord(point) || !isRecord(point.value) || !isRecord(point.interval)) continue
    const raw = point.value.int64Value ?? point.value.doubleValue
    const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : typeof raw === 'number' ? raw : undefined
    const endTime = point.interval.endTime
    if (value === undefined || !Number.isFinite(value) || value < 0 || typeof endTime !== 'string' || !Number.isFinite(Date.parse(endTime))) continue
    return { metric, dimensions, value, endTime, ...(location ? { location } : {}) }
  }
  return undefined
}

async function fetchUsage(project: string, selectedLocation: string, token: string, signal: AbortSignal, fetcher: typeof fetch): Promise<{ points: VertexQuotaUsagePoint[]; message?: string }> {
  const endTime = new Date()
  const startTime = new Date(endTime.getTime() - 60 * 60_000)
  const byMetric = await Promise.all(MONITORED_METRICS.map(async metric => {
    const points: VertexQuotaUsagePoint[] = []
    const params = new URLSearchParams({
      filter: `project = "${project}" AND metric.type="${metric}" AND resource.type="aiplatform.googleapis.com/Location"`,
      'interval.startTime': startTime.toISOString(),
      'interval.endTime': endTime.toISOString(),
      pageSize: '250',
    })
    const seen = new Set<string>()
    for (let page = 0; page < MAX_MONITORING_PAGES; page++) {
      let result: { status: number; body: unknown }
      try {
        result = await getJson(`${MONITORING}/projects/${encodeURIComponent(project)}/timeSeries?${params}`, token, signal, fetcher, project)
      } catch (error) {
        if (signal.aborted) throw error
        return { points, message: 'Cloud Monitoring 请求失败。' }
      }
      if (result.status === 404) break
      if (result.status !== 200) return { points, message: `Cloud Monitoring HTTP ${result.status}` }
      if (!isRecord(result.body) || (result.body.timeSeries !== undefined && !Array.isArray(result.body.timeSeries))) {
        return { points, message: 'Cloud Monitoring 返回格式无效。' }
      }
      for (const series of Array.isArray(result.body.timeSeries) ? result.body.timeSeries : []) {
        const reading = latestPoint(series, metric)
        if (reading) points.push(reading)
      }
      const next = result.body.nextPageToken
      if (typeof next !== 'string' || next === '') break
      if (seen.has(next) || page === MAX_MONITORING_PAGES - 1) return { points, message: 'Cloud Monitoring 仅显示部分采样。' }
      seen.add(next)
      params.set('pageToken', next)
    }
    return { points }
  }))
  const all = byMetric.flatMap(result => result.points)
  all.sort((a, b) => Number(b.location === selectedLocation) - Number(a.location === selectedLocation)
    || Date.parse(b.endTime) - Date.parse(a.endTime) || (a.location ?? '').localeCompare(b.location ?? '') || a.metric.localeCompare(b.metric))
  const problems = [...new Set(byMetric.flatMap(result => result.message ? [result.message] : []))]
  if (all.length > 64 && !problems.includes('Cloud Monitoring 仅显示部分采样。')) problems.push('Cloud Monitoring 仅显示部分采样。')
  return { points: all.slice(0, 64), ...(problems.length > 0 ? { message: problems.join('；') } : {}) }
}

/**
 * 读取 Vertex AI 配额（限额）与 Cloud Monitoring 里的配额用量。
 *
 * 限额来自 Service Usage；Monitoring 展示项目内带区域标记的最新采样，不是窗口合计或剩余额度。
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
    usage = await fetchUsage(project, location, token, signal, fetcher)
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
