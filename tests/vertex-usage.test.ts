import { describe, expect, it } from 'vitest'
import { VertexUsageStore } from '../src/vertex/usage.js'

const model = 'gemini-3.7-flash'

describe('Vertex usage store', () => {
  it('counts requests and tokens from usageMetadata, per model and in total', () => {
    let now = 0
    const store = new VertexUsageStore(() => now)
    store.activate('identity-a')
    const first = store.start(model)
    const second = store.start(model)
    store.reportUsage(first, model, { inputTokens: 100, outputTokens: 20, reasoningTokens: 5, totalTokens: 125 })
    const snapshot = store.snapshot()
    expect(snapshot.models).toHaveLength(1)
    expect(snapshot.models[0]).toMatchObject({
      model,
      today: { requests: 2, inputTokens: 100, outputTokens: 20, reasoningTokens: 5, reportedRequests: 1 },
      minute: { requests: 2, inputTokens: 100, outputTokens: 20, reasoningTokens: 5, reportedRequests: 1 },
    })
    expect(snapshot.today).toMatchObject({ requests: 2, inputTokens: 100, outputTokens: 20, reasoningTokens: 5 })
    expect(second).toBeDefined()
  })

  it('drops stale attempts after the credential identity changes', () => {
    let now = 0
    const store = new VertexUsageStore(() => now)
    store.activate('identity-a')
    const stale = store.start(model)
    store.activate('identity-b')
    store.reportUsage(stale, model, { inputTokens: 100, outputTokens: 20 })
    store.record429(stale, 'http', { retryAfterMs: 1000 })
    const snapshot = store.snapshot()
    expect(snapshot.today).toMatchObject({ requests: 0, inputTokens: 0, outputTokens: 0 })
    expect(snapshot.models).toHaveLength(0)
    expect(snapshot.last429).toBeUndefined()
  })

  it('keeps the latest structured 429 and rolls the Pacific day', () => {
    let now = new Date('2026-11-27T23:59:00Z').getTime() // Pacific 15:59 on 11/27
    const store = new VertexUsageStore(() => now)
    store.activate('identity-a')
    const first = store.start(model)
    now += 30_000
    const second = store.start(model)
    store.record429(first, 'http', { retryAfterMs: 1000, quotaId: 'GenerateRequestsPerDayPerProject' })
    now += 30_000
    store.record429(second, 'sse', { quotaMetric: 'aiplatform.googleapis.com/x', quotaId: 'RPM', quotaValue: '600' })
    expect(store.snapshot().last429).toMatchObject({ source: 'sse', quotaId: 'RPM', quotaValue: '600' })
    now = new Date('2026-11-28T08:01:00Z').getTime() // Pacific 00:01 on 11/28
    expect(store.snapshot().pacificDay).toBe('2026-11-28')
    expect(store.snapshot().today).toMatchObject({ requests: 0, inputTokens: 0 })
  })

  it('expires minute windows', () => {
    let now = 0
    const store = new VertexUsageStore(() => now)
    store.activate('identity-a')
    const attempt = store.start(model)
    store.reportUsage(attempt, model, { inputTokens: 10, outputTokens: 2 })
    expect(store.snapshot().minute.requests).toBe(1)
    now += 61_000
    expect(store.snapshot().minute.requests).toBe(0)
    expect(store.snapshot().today.requests).toBe(1)
  })
})
