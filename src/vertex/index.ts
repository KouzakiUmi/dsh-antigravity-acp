import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subprocess'
import { homedir } from 'node:os'
import { createLiveProxiedFetch } from '../runtime/proxied-fetch.js'
import { resolveHttpsProxy } from '../runtime/proxy-env.js'
import { readVertexAccessToken } from './adc.js'
import { VertexAdapter } from './adapter.js'
import { VERTEX_PROVIDER_ID } from './endpoints.js'
import { resolveVertexScope } from './environment.js'
import { VertexPricingService, type VertexPricingResult } from './pricing.js'
import { fetchVertexQuota, type VertexQuotaRequest, type VertexQuotaResult } from './quota.js'
import { VertexUsageStore, type VertexUsageResult } from './usage.js'


export const name = 'antigravity-vertex-ai-router'
export const inject = ['llm', 'subprocess']

export function apply(ctx: Context): void {
  ctx.inject(['antigravityVertexSettings'], mount)
}

function mount(ctx: Context): void {
  const settings = ctx.antigravityVertexSettings
  const subprocess = ctx.subprocess
  const readProxy = () => {
    const { proxyUrl, proxyBypass } = settings.proxySettings()
    return resolveHttpsProxy({ url: proxyUrl, bypass: proxyBypass })
  }
  const fetch = createLiveProxiedFetch(readProxy)
  const token = (signal: AbortSignal) => readVertexAccessToken(subprocess, signal, readProxy(), {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    serviceAccountKey: settings.serviceAccountKey?.(),
  }, { fetch })
  const usageStore = new VertexUsageStore()
  const pricing = new VertexPricingService({ token, fetch, project: () => settings.project()?.trim() ?? '' })
  const usageIdentity = () => JSON.stringify([
    settings.project()?.trim() ?? '',
    settings.location()?.trim() ?? '',
    settings.serviceAccountKey?.() ?? '',
  ])
  const adapter = new VertexAdapter({ settings, fetch, token, usage: usageStore, usageIdentity })
  ctx.provide('antigravityVertexCatalog', { models: () => adapter.discoverModels() })
  ctx.provide('antigravityVertexUsage', {
    snapshot: () => {
      const snapshot = usageStore.snapshot()
      const scope = resolveVertexScope(settings.project(), settings.location())
      const cost = pricing.estimate(snapshot, scope.location)
      return cost === undefined ? snapshot : { ...snapshot, cost }
    },
  })
  ctx.provide('antigravityVertexQuotas', {
    fetch: async (request: VertexQuotaRequest) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 60_000)
      try {
        return await fetchVertexQuota({ ...request, token: await token(controller.signal), fetch, signal: controller.signal })
      } catch (error) {
        return { status: 'error', message: error instanceof Error ? error.message : String(error) }
      } finally { clearTimeout(timer) }
    },
  })
  ctx.provide('antigravityVertexPricing', { load: (refresh: boolean) => pricing.load(refresh) })
  let unregister: (() => void) | undefined
  const refresh = () => {
    adapter.syncScope()
    if (settings.enabled() && unregister === undefined) unregister = ctx.llm.registerAdapter([VERTEX_PROVIDER_ID], adapter)
    else if (!settings.enabled() && unregister !== undefined) { const remove = unregister; unregister = undefined; remove() }
    else if (unregister !== undefined) notify(ctx)
  }

  ctx.effect(function* () {
    const unsubscribe = settings.subscribe(() => {
      try { refresh() } catch { ctx.logger?.warn?.('antigravity-vertex-ai: 路由刷新失败') }
    })
    yield () => {
      adapter.dispose()
      unsubscribe()
      try { unregister?.() } finally {
        unregister = undefined
        void fetch.close().catch(() => ctx.logger?.warn?.('antigravity-vertex-ai: 代理连接回收失败'))
      }
    }
    refresh()
  }, 'Vertex AI 路由生命周期')
}

function notify(ctx: Context): void {
  try { ctx.emit('llm/models-updated', VERTEX_PROVIDER_ID) } catch { /* A listener cannot veto catalog changes. */ }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    antigravityVertexUsage: { snapshot(): VertexUsageResult }
    antigravityVertexQuotas: { fetch(request: VertexQuotaRequest): Promise<VertexQuotaResult> }
    antigravityVertexPricing: { load(refresh: boolean): Promise<VertexPricingResult> }
  }
}
