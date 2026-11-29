import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { VertexUsageCost, VertexUsageSnapshot } from './usage.js'

const CATALOG_URL = 'https://cloudbilling.googleapis.com/v1/services/C7E2-9256-1C43/skus'
const PAGE_SIZE = 500
const MAX_PAGES = 80
const CATALOG_TIMEOUT_MS = 165_000
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const CACHE_VERSION = 1

export interface VertexModelPricing {
  inputPerMillion: number
  outputPerMillion: number
  thinkingOutputPerMillion?: number
}
export interface VertexPricingSnapshot {
  status: 'ok'
  fetchedAt: string
  currency: string
  source: 'catalog' | 'cache'
  /** 键：`模型ID归一化|区域变体`（区域变体：global / regional / none）。 */
  models: Record<string, VertexModelPricing>
}
export type VertexPricingResult = VertexPricingSnapshot | { status: 'error'; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function modelKey(display: string): string {
  return display.toLowerCase().replace(/[^a-z0-9.]+/gu, '-').replace(/^-+|-+$/gu, '')
}

/** 目录模型 ID 的候选归一化键：逐步去掉非计费维度的后缀（qcd / latest / preview / ga…）。 */
function modelCandidates(id: string): string[] {
  const out = new Set([id.toLowerCase()])
  const suffixes = ['-qcd', '-latest', '-preview', '-experimental', '-exp', '-ga', '-001']
  let current = id.toLowerCase()
  let changed = true
  while (changed) {
    changed = false
    for (const suffix of suffixes) {
      if (current.endsWith(suffix) && current.length > suffix.length) {
        current = current.slice(0, -suffix.length)
        out.add(current)
        changed = true
      }
    }
  }
  return [...out]
}

function locationKind(location: string): 'global' | 'regional' {
  return location === 'global' || location === 'us' || location === 'eu' ? 'global' : 'regional'
}

function pricePerMillion(unitPrice: Record<string, unknown>): number | undefined {
  const units = Number(unitPrice.units ?? 0)
  const nanos = Number(unitPrice.nanos ?? 0)
  if (!Number.isFinite(units) || !Number.isFinite(nanos)) return undefined
  const value = Math.round((units + nanos / 1e9) * 1e6 * 1e6) / 1e6
  return value > 0 && Number.isFinite(value) ? value : undefined
}

/**
 * 解析 Billing Catalog 的 SKU 描述。只识别 Gemini 系列的**标准档在线文本**
 * 价格（`{模型} [Global|Regional] Text Input/Output - Predictions`），
 * 批量 / 缓存 / Priority / Flex / 长上下文等变体不计入估算。
 */
/** 解析 Billing Catalog SKU 列表；导出供测试与离线校验使用。 */
export function parseVertexSkus(skus: unknown[]): { models: Record<string, VertexModelPricing>; currency: string } {
  const models: Record<string, VertexModelPricing> = {}
  let currency = 'USD'
  const entry = (key: string): VertexModelPricing => (models[key] ??= { inputPerMillion: 0, outputPerMillion: 0 })
  for (const raw of skus) {
    if (!isRecord(raw) || typeof raw.description !== 'string') continue
    const description = raw.description
    if (/batch|caching|cache|priority|flex|deferred|off-peak|storage|long/iu.test(description)) continue
    const pricingInfo = Array.isArray(raw.pricingInfo) ? raw.pricingInfo[0] : undefined
    if (!isRecord(pricingInfo)) continue
    const expression = isRecord(pricingInfo.pricingExpression) ? pricingInfo.pricingExpression : undefined
    if (!isRecord(expression) || expression.usageUnit !== 'count' || !Array.isArray(expression.tieredRates)) continue
    const rate = expression.tieredRates.find(item => isRecord(item) && isRecord(item.unitPrice))
    if (rate === undefined || !isRecord(rate.unitPrice)) continue
    const price = pricePerMillion(rate.unitPrice)
    if (price === undefined) continue
    if (typeof rate.unitPrice.currencyCode === 'string') currency = rate.unitPrice.currencyCode

    let match = /^(.+?) (Global|Regional) Text Input(?: \([^)]*\))? - Predictions$/u.exec(description)
    if (match !== null) {
      const key = `${modelKey(match[1]!)}|${match[2] === 'Global' ? 'global' : 'regional'}`
      entry(key).inputPerMillion = price
      continue
    }
    match = /^(.+?) (Global|Regional) Text Output(?: \([^)]*\))? - Predictions$/u.exec(description)
    if (match !== null) {
      const key = `${modelKey(match[1]!)}|${match[2] === 'Global' ? 'global' : 'regional'}`
      entry(key).outputPerMillion = price
      continue
    }
    match = /^(.+?) Thinking Text Output(?: \([^)]*\))? - Predictions$/u.exec(description)
    if (match !== null) {
      const key = `${modelKey(match[1]!)}|none`
      entry(key).thinkingOutputPerMillion = price
      continue
    }
    match = /^(.+?) Text Input(?: \([^)]*\))? - Predictions$/u.exec(description)
    if (match !== null) {
      const key = `${modelKey(match[1]!)}|none`
      entry(key).inputPerMillion = price
      continue
    }
    match = /^(.+?) Text Output(?: \([^)]*\))? - Predictions$/u.exec(description)
    if (match !== null) {
      const key = `${modelKey(match[1]!)}|none`
      entry(key).outputPerMillion = price
      continue
    }
  }
  return { models, currency }
}

export function pricingForModel(snapshot: VertexPricingSnapshot, modelId: string, location: string): VertexModelPricing | undefined {
  const order = locationKind(location) === 'global' ? ['global', 'none', 'regional'] : ['regional', 'none', 'global']
  for (const candidate of modelCandidates(modelId)) {
    for (const variant of order) {
      const hit = snapshot.models[`${candidate}|${variant}`]
      if (hit !== undefined && (hit.inputPerMillion > 0 || hit.outputPerMillion > 0)) return hit
    }
  }
  return undefined
}

export type VertexCostEstimate = VertexUsageCost

/**
 * 用本地累计的 token 与 Billing Catalog 目录价估算费用（**估算值，不是账单**）。
 * - 输入 token 按 Text Input 价；输出 token 按 Text Output 价；
 *   思考 token 优先按 Thinking Text Output 价（无单独价格时按输出价）。
 * - 未匹配到价格的模型列入 missing，不计入合计。
 */
export function estimateVertexCost(snapshot: VertexPricingSnapshot, usage: VertexUsageSnapshot, location: string): VertexCostEstimate {
  const models: Array<{ model: string; cost: number }> = []
  const missing: string[] = []
  for (const row of usage.models) {
    const pricing = pricingForModel(snapshot, row.model, location)
    if (pricing === undefined || row.today.reportedRequests < row.today.requests
      || (row.today.inputTokens > 0 && pricing.inputPerMillion <= 0)
      || (row.today.outputTokens > 0 && pricing.outputPerMillion <= 0)
      || (row.today.reasoningTokens > 0 && (pricing.thinkingOutputPerMillion ?? pricing.outputPerMillion) <= 0)) {
      missing.push(row.model)
      continue
    }
    const input = row.today.inputTokens / 1e6 * pricing.inputPerMillion
    const output = row.today.outputTokens / 1e6 * pricing.outputPerMillion
    const reasoning = row.today.reasoningTokens / 1e6 * (pricing.thinkingOutputPerMillion ?? pricing.outputPerMillion)
    const cost = input + output + reasoning
    models.push({ model: row.model, cost })
  }
  return { currency: snapshot.currency, total: models.reduce((sum, item) => sum + item.cost, 0), models, missing }
}

interface CacheFile {
  version: number
  fetchedAt: string
  currency: string
  models: Record<string, VertexModelPricing>
}

/**
 * 拉取并缓存 Vertex AI 目录价格（Billing Catalog，服务 ID C7E2-9256-1C43）。
 *
 * 目录约一万条 SKU、分页返回，首次拉取可能需要几分钟；结果在内存与
 * `~/.cache/dsh-google-one/vertex-pricing.json` 各缓存 24 小时。
 */
export class VertexPricingService {
  private cache?: VertexPricingSnapshot
  private loading?: Promise<VertexPricingResult>

  constructor(private readonly options: {
    token(signal: AbortSignal): Promise<string>
    fetch: typeof fetch
    project(): string
    now?: () => number
    cacheFile?: string
    timeoutMs?: number
  }) {}

  async load(force = false): Promise<VertexPricingResult> {
    const now = this.options.now?.() ?? Date.now()
    if (this.cache !== undefined && isFresh(this.cache.fetchedAt, now)) return this.cache
    if (this.loading !== undefined) return this.loading
    if (!force) return await this.readCache(now) ?? { status: 'error', message: '价格目录未加载。' }
    // Coalesce the disk read too, so a fast failed fetch cannot race slower concurrent reads.
    this.loading = this.readCache(now).then(disk => disk ?? this.fetch()).finally(() => { this.loading = undefined })
    return this.loading
  }

  /** 只用已缓存的目录估算费用；未加载时返回 undefined。 */
  estimate(usage: VertexUsageSnapshot, location: string): VertexCostEstimate | undefined {
    if (this.cache === undefined) return undefined
    return estimateVertexCost(this.cache, usage, location)
  }

  private async readCache(now: number): Promise<VertexPricingSnapshot | undefined> {
    try {
      const path = this.options.cacheFile ?? cachePath()
      const raw = JSON.parse(await readFile(path, 'utf8')) as CacheFile
      if (raw.version !== CACHE_VERSION || typeof raw.fetchedAt !== 'string' || !isRecord(raw.models)) return undefined
      if (!isFresh(raw.fetchedAt, now)) return undefined
      const price = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0
      if (!Object.values(raw.models).every(model => isRecord(model) && price(model.inputPerMillion) && price(model.outputPerMillion)
        && (model.thinkingOutputPerMillion === undefined || price(model.thinkingOutputPerMillion)))) return undefined
      const snapshot: VertexPricingSnapshot = { status: 'ok', fetchedAt: raw.fetchedAt, currency: typeof raw.currency === 'string' ? raw.currency : 'USD', source: 'cache', models: raw.models }
      this.cache = snapshot
      return snapshot
    } catch { return undefined }
  }

  private async fetch(): Promise<VertexPricingResult> {
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? CATALOG_TIMEOUT_MS)
    try {
      const project = this.options.project()
      if (project === '') return { status: 'error', message: '请先配置 Vertex AI 项目再读取价格。' }
      const token = await this.options.token(signal)
      const skus: unknown[] = []
      let pageToken: string | undefined
      const seen = new Set<string>()
      let pages = 0
      do {
        signal.throwIfAborted()
        if (++pages > MAX_PAGES) return { status: 'error', message: '价格目录超过读取上限。' }
        const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) })
        if (pageToken !== undefined) params.set('pageToken', pageToken)
        const response = await this.options.fetch(`${CATALOG_URL}?${params}`, {
          headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'x-goog-user-project': project },
          signal, redirect: 'error',
        })
        if (!response.ok) return { status: 'error', message: `Billing Catalog HTTP ${response.status}` }
        const body: unknown = await response.json()
        if (!isRecord(body) || !Array.isArray(body.skus)) return { status: 'error', message: 'Billing Catalog 返回格式无效' }
        skus.push(...body.skus)
        pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken.length > 0 ? body.nextPageToken : undefined
        if (pageToken !== undefined) {
          if (seen.has(pageToken)) return { status: 'error', message: '价格目录返回了重复分页。' }
          seen.add(pageToken)
        }
      } while (pageToken !== undefined)
      signal.throwIfAborted()
      const { models, currency } = parseVertexSkus(skus)
      if (Object.keys(models).length === 0) return { status: 'error', message: 'Billing Catalog 中未找到可用的 Gemini 文本价格' }
      const snapshot: VertexPricingSnapshot = { status: 'ok', fetchedAt: new Date(this.options.now?.() ?? Date.now()).toISOString(), currency, source: 'catalog', models }
      this.cache = snapshot
      try {
        const path = this.options.cacheFile ?? cachePath()
        await mkdir(dirname(path), { recursive: true })
        const cache: CacheFile = { version: CACHE_VERSION, fetchedAt: snapshot.fetchedAt, currency, models }
        await writeFile(path, JSON.stringify(cache), 'utf8')
      } catch { /* 磁盘缓存失败不影响内存结果 */ }
      return snapshot
    } catch {
      if (signal.aborted) return { status: 'error', message: '价格目录读取超时，请重试。' }
      return { status: 'error', message: '无法读取价格目录，请检查凭据和网络。' }
    }
  }
}

function isFresh(fetchedAt: string, now: number): boolean {
  const age = now - Date.parse(fetchedAt)
  return age >= 0 && age < CACHE_TTL_MS
}

function cachePath(): string {
  return join(homedir(), '.cache', 'dsh-google-one', 'vertex-pricing.json')
}
