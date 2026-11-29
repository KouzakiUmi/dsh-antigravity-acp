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
})
