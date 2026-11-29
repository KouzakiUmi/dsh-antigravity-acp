import { describe, expect, it } from 'vitest'
import { fetchVertexQuota } from '../src/vertex/quota.js'

const scope = { project: 'fixture-project', location: 'global', token: 'synthetic', signal: new AbortController().signal }
const serviceUsage = (input: Parameters<typeof fetch>[0]) => new URL(String(input)).hostname === 'serviceusage.googleapis.com'
describe('Vertex quota diagnostics', () => {
  it('reports access denial instead of successful empty quotas', async () => {
    const result = await fetchVertexQuota({ ...scope, fetch: async (input) =>
      serviceUsage(input) ? new Response('{}', { status: 403 }) : Response.json({}) })
    expect(result).toEqual({ status: 'error', message: expect.stringContaining('403') })
  })

  it('uses the newest Monitoring point and treats an empty API page as normal', async () => {
    let monitoring = 0
    const result = await fetchVertexQuota({ ...scope, fetch: async (input) =>
      serviceUsage(input) ? new Response('{}', { status: 404 }) : Response.json(monitoring++ === 0 ? { timeSeries: [{
        metric: { labels: {} }, points: [
          { value: { int64Value: '100' }, interval: { endTime: '2026-11-29T12:00:00Z' } },
          { value: { int64Value: '10' }, interval: { endTime: '2026-11-29T11:05:00Z' } },
        ],
      }] } : {}) })
    expect(result).toMatchObject({ status: 'ok', metrics: [], usage: [{ value: 100, endTime: '2026-11-29T12:00:00Z' }] })
    expect(result).not.toHaveProperty('monitoringMessage')
  })

  it('keeps projects and sample locations identifiable, including global metrics and paginated results', async () => {
    const stamp = '2026-11-29T12:00:00Z'
    const point = (location: string, value: number) => ({
      resource: { labels: { location } }, metric: { labels: { base_model: 'gemini-4-hydrogen' } },
      points: [{ value: { int64Value: 'bad' }, interval: { endTime: stamp } },
        { value: { int64Value: String(value) }, interval: { endTime: stamp } }],
    })
    const queries: string[] = []
    const result = await fetchVertexQuota({ ...scope, location: 'us-central1', fetch: async input => {
      if (serviceUsage(input)) return new Response('{}', { status: 404 })
      const params = new URL(String(input)).searchParams
      const filter = params.get('filter') ?? ''
      queries.push(filter)
      if (filter.includes('global_generate_content_requests')) return Response.json({ timeSeries: [point('global', 8)] })
      if (filter.includes('/generate_content_requests')) {
        return Response.json(params.has('pageToken') ? { timeSeries: [point('us-central1', 12)] }
          : { timeSeries: [point('asia-east1', 97)], nextPageToken: 'more' })
      }
      return Response.json({})
    } })
    expect(queries).toHaveLength(5)
    expect(queries.every(query => query.includes('project = "fixture-project"'))).toBe(true)
    expect(result).toMatchObject({ status: 'ok', usage: [
      { value: 12, location: 'us-central1', endTime: stamp },
      { value: 97, location: 'asia-east1' },
      { value: 8, location: 'global' },
    ] })
  })

  it('preserves earlier samples and flags truncated pagination', async () => {
    const result = await fetchVertexQuota({ ...scope, fetch: async input => {
      if (serviceUsage(input)) return new Response('{}', { status: 404 })
      return Response.json({ nextPageToken: 'repeated' })
    } })
    expect(result).toMatchObject({ status: 'ok', monitoringMessage: expect.stringContaining('部分采样') })
  })
})
