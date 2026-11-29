import { readProxyText } from '../proxy/transport.js'
import { redactSensitiveText } from '../runtime/redact.js'
import type { AistudioRateLimitDetails } from './usage.js'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text.trim().replace(/^\)\]\}'(?:\r?\n)?/u, '')) as unknown } catch { return undefined }
}

export function inspectAistudioEvent(data: string): { input?: number; limited?: AistudioRateLimitDetails } {
  const frame = parseJson(data)
  if (!isRecord(frame)) return {}
  const root = isRecord(frame.response) ? frame.response : frame
  const error = isRecord(frame.error) ? frame.error : root.error
  const usage = root.usageMetadata ?? frame.usageMetadata
  const input = isRecord(usage) ? usage.promptTokenCount : undefined
  return {
    ...(typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 ? { input } : {}),
    ...(isRecord(error) && (error.code === 429 || error.status === 429 || error.status === 'RESOURCE_EXHAUSTED' || error.code === 'RESOURCE_EXHAUSTED')
      ? { limited: rateLimitDetails(error) } : {}),
  }
}

export async function readAistudioError(response: Response, key: string, observedAt: number, signal?: AbortSignal): Promise<{ detail: string; rateLimit: AistudioRateLimitDetails }> {
  let text = ''
  try { text = await readProxyText(response, { maxBytes: 64 * 1024, idleTimeoutMs: 5_000, totalTimeoutMs: 5_000, ...(signal === undefined ? {} : { signal }) }) } catch { /* HTTP status and headers remain authoritative */ }
  const parsed = parseJson(text)
  const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
  const rateLimit = rateLimitDetails(error)
  const headerDelay = retryAfter(response.headers.get('retry-after'), observedAt)
  if (headerDelay !== undefined) rateLimit.retryAfterMs = headerDelay
  return { detail: response.status === 429 ? '' : redactAistudioError(typeof error?.message === 'string' ? error.message : text, key), rateLimit }
}

export function redactAistudioError(text: string, key?: string): string {
  // Replace the complete known value before truncating, including JSON and URL spellings.
  if (key) {
    for (const value of new Set([key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)])) text = text.replaceAll(value, '***')
  }
  return redactSensitiveText(text)
    .replace(/\bAIza[\w-]{20,}/gu, '***')
    .replace(/([?&]key=)[^&#\s"']+/giu, '$1***')
    .replace(/(x-goog-api-key["']?\s*[:=]\s*)["']?[^,\s"'}]+/giu, '$1***')
    .trim().slice(0, 300)
}

/**
 * 429 详情里的配额字段是上游控制的自由文本；只保留机器可读的标识符形态，
 * 其余（可能包含错误消息/凭据回显）一律丢弃。
 */
function quotaField(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text.length === 0 || text.length > maxLength || !/^[A-Za-z0-9._:/=+-]+$/u.test(text)) return undefined
  return redactAistudioError(text)
}

function rateLimitDetails(error: Record<string, unknown> | undefined): AistudioRateLimitDetails {
  const result: AistudioRateLimitDetails = {}
  if (!Array.isArray(error?.details)) return result
  for (const detail of error.details.slice(0, 32)) {
    if (!isRecord(detail)) continue
    if (detail['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure') {
      result.quotaFailure = true
      if (Array.isArray(detail.violations)) {
        for (const violation of detail.violations.slice(0, 8)) {
          if (!isRecord(violation)) continue
          const metric = quotaField(violation.quotaMetric, 300)
          const id = quotaField(violation.quotaId, 200)
          const value = quotaField(violation.quotaValue, 50)
          if (metric !== undefined) result.quotaMetric = metric
          if (id !== undefined) result.quotaId = id
          if (value !== undefined) result.quotaValue = value
        }
      }
    }
    if (detail['@type'] === 'type.googleapis.com/google.rpc.RetryInfo' && typeof detail.retryDelay === 'string' && /^\d{1,12}(?:\.\d{1,9})?s$/.test(detail.retryDelay)) {
      const ms = Math.ceil(Number(detail.retryDelay.slice(0, -1)) * 1000)
      if (Number.isSafeInteger(ms)) result.retryAfterMs = ms
    }
  }
  return result
}

function retryAfter(value: string | null, at: number): number | undefined {
  if (value === null || value.length > 64) return undefined
  if (/^\d{1,12}$/.test(value)) return Number(value) * 1000
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return undefined
  const ms = Date.parse(value) - at
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined
}
