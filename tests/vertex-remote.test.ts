import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { llmError } from '../src/runtime/llm-error.js'
import { AgYVertexService, AGY_VERTEX_INVOCATIONS } from '../src/vertex/remote.js'
import type { VertexPricingResult } from '../src/vertex/pricing.js'
import type { VertexQuotaResult } from '../src/vertex/quota.js'
import type { VertexUsageResult } from '../src/vertex/usage.js'

describe('Vertex Typert catalog', () => {
  const scope = { project: '', location: '' }
  const authStatus = vi.fn(async (verify: boolean) => ({ mode: 'auto' as const, source: 'gcloud' as const, project: 'test-project', location: 'global', state: verify ? 'verified' as const : 'selected' as const }))
  const usage = (): VertexUsageResult => ({ status: 'ok', pacificDay: '2026-11-29', since: new Date(0).toISOString(),
    minute: { requests: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, reportedRequests: 0 },
    today: { requests: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, reportedRequests: 0 }, models: [] })
  const quotas = vi.fn(async (_request: unknown): Promise<VertexQuotaResult> => ({ status: 'ok', fetchedAt: new Date(0).toISOString(), metrics: [], usage: [] }))
  const pricing = vi.fn(async (_refresh: boolean): Promise<VertexPricingResult> => ({ status: 'error', message: 'not loaded' }))

  it('reads the currently attached Host catalog and returns only validated IDs', async () => {
    const ctx = new Context()
    let catalog: Context['antigravityVertexCatalog']
    await ctx.plugin(AgYVertexService, { catalog: () => catalog, savedScope: () => scope, usage, quotas, pricing, authStatus })
    try {
      const service = ctx.get('agyVertex') as AgYVertexService
      await expect(service.authStatus({ verify: false })).resolves.toMatchObject({ state: 'selected', source: 'gcloud' })
      await expect(service.authStatus({ verify: true })).resolves.toMatchObject({ state: 'verified' })
      await expect(service.authStatus({ verify: 'yes' })).rejects.toThrow('AuthRequest')
      await expect(service.authStatus({ verify: true, token: 'invalid' })).rejects.toThrow('AuthRequest')
      await expect(service.models(scope)).resolves.toMatchObject({ status: 'error' })
      const models = vi.fn(async () => ['gemini-4-neon', 'gemini-4-neon'])
      catalog = { models }
      await expect(service.models(scope)).resolves.toEqual({ status: 'ok', ids: ['gemini-4-neon'] })
      expect(models).toHaveBeenCalledOnce()
      catalog = undefined
      await expect(service.models(scope)).resolves.toMatchObject({ status: 'error' })
    } finally { await ctx.fiber.dispose() }
  })

  it('maps an upstream error without returning its message or normalized request metadata', async () => {
    const ctx = new Context()
    await ctx.plugin(AgYVertexService, { savedScope: () => scope, catalog: () => ({ models: async () => { throw llmError('synthetic sensitive upstream data', 'FORBIDDEN') } }), usage, quotas, pricing, authStatus })
    try {
      const result = await (ctx.get('agyVertex') as AgYVertexService).models(scope)
      expect(result).toMatchObject({ status: 'error', message: expect.stringContaining('serviceusage.services.use') })
      expect(JSON.stringify(result)).not.toContain('synthetic')
    } finally { await ctx.fiber.dispose() }
  })

  it('rejects browser scope drift before sending and after a pending response', async () => {
    const ctx = new Context()
    const stale = { project: 'fixture-old', location: 'global' }
    const current = { project: 'fixture-new', location: 'global' }
    let saved = current
    let release!: (ids: string[]) => void
    const gate = new Promise<string[]>(resolve => { release = resolve })
    const models = vi.fn(() => gate)
    await ctx.plugin(AgYVertexService, { savedScope: () => saved, catalog: () => ({ models }), usage, quotas, pricing, authStatus })
    try {
      const service = ctx.get('agyVertex') as AgYVertexService
      const expected = { status: 'error', message: expect.stringContaining('配置已变更') }
      await expect(service.models(stale)).resolves.toMatchObject(expected)
      expect(models).not.toHaveBeenCalled()
      const pending = service.models(current)
      expect(models).toHaveBeenCalledOnce()
      saved = stale
      release(['gemini-4-neon'])
      await expect(pending).resolves.toMatchObject(expected)
    } finally { release([]); await ctx.fiber.dispose() }
  })

  it('registers a strictly validated remote contract', () => {
    const [invocation] = AGY_VERTEX_INVOCATIONS
    expect(invocation).toMatchObject({ namespace: 'agyVertex', method: 'models', parameters: [{ name: 'scope', source: 'json' }] })
    const result = invocation!.result
    if (result.mode !== 'strict') throw new Error('Expected strict codec')
    const schema = result.create()
    expect(() => schema.parse({ status: 'ok', ids: ['https://example.invalid'] })).toThrow(TypeError)
    expect(() => schema.parse({ status: 'ok', ids: ['gemini-4-image'] })).toThrow(TypeError)
    expect(() => schema.parse({ status: 'ok', ids: Array(513).fill('gemini-fixture') })).toThrow(TypeError)
  })
})
