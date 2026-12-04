import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subprocess'
import { homedir } from 'node:os'
import { createLiveProxiedFetch } from '../runtime/proxied-fetch.js'
import { resolveHttpsProxy } from '../runtime/proxy-env.js'
import { describeVertexCredential, readVertexAccessToken, vertexCredentialErrorMessage, type VertexCredentialSource, type VertexAuthStatus } from './adc.js'
import { VertexAdapter } from './adapter.js'
import { isVertexLocation, isVertexProject, validVertexScope, VERTEX_PROVIDER_ID } from './endpoints.js'
import { AgYVertexService } from './remote.js'
import { resolveVertexScope } from './environment.js'
import { VertexPricingService, type VertexPricingResult } from './pricing.js'
import { fetchVertexQuota, type VertexQuotaRequest, type VertexQuotaResult } from './quota.js'
import { VertexUsageStore, type VertexUsageResult } from './usage.js'


export const name = 'google-one-vertex'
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
  const authHost = () => ({
    platform: process.platform,
    home: homedir(),
    env: process.env,
    serviceAccountKey: settings.serviceAccountKey?.(),
    mode: settings.authMode?.(),
  })
  const token = (signal: AbortSignal, onSource?: (source: VertexCredentialSource) => void) =>
    readVertexAccessToken(subprocess, signal, readProxy(), authHost(), { fetch, onSource })
  const usageStore = new VertexUsageStore()
  const pricing = new VertexPricingService({ token, fetch, project: () => resolveVertexScope(settings.project(), settings.location()).project })
  const usageIdentity = () => JSON.stringify([
    settings.project()?.trim() ?? '',
    settings.location()?.trim() ?? '',
    settings.authMode?.() ?? '',
    settings.serviceAccountKey?.() ?? '',
  ])
  const operationScope = () => JSON.stringify([usageIdentity(), settings.proxySettings(), settings.enabled()])
  let lastScope = operationScope()
  let inspection = new AbortController()
  async function authStatus(verify: boolean): Promise<VertexAuthStatus> {
    const host = authHost()
    const scope = resolveVertexScope(settings.project(), settings.location())
    const result: VertexAuthStatus = { ...describeVertexCredential(host), state: 'selected',
      project: isVertexProject(scope.project) ? scope.project : '', location: isVertexLocation(scope.location) ? scope.location : '' }
    if (!verify) return result
    const signal = inspection.signal
    try {
      await token(signal, source => { result.source = source })
      signal.throwIfAborted()
      return { ...result, state: 'verified' }
    } catch (error) {
      return { ...result, state: 'error', message: signal.aborted ? 'Vertex AI 配置已变更，请重新检查凭据。'
        : vertexCredentialErrorMessage(error) ?? '无法验证 Vertex AI 凭据，请检查所选来源和宿主网络。' }
    }
  }
  const adapter = new VertexAdapter({ settings, fetch, token, usage: usageStore, usageIdentity })
  const catalog = { models: () => adapter.discoverModels() }
  ctx.provide('antigravityVertexCatalog', catalog)
  const usage = {
    snapshot: () => {
      const snapshot = usageStore.snapshot()
      const scope = resolveVertexScope(settings.project(), settings.location())
      const cost = pricing.estimate(snapshot, scope.location)
      return cost === undefined ? snapshot : { ...snapshot, cost }
    },
  }
  ctx.provide('antigravityVertexUsage', usage)
  const quotas = {
    fetch: async (request: VertexQuotaRequest): Promise<VertexQuotaResult> => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 60_000)
      try {
        const scope = resolveVertexScope(request.project, request.location)
        if (!validVertexScope(scope)) return { status: 'error', message: '请保存有效的 Vertex AI 项目与区域，或设置宿主环境变量。' }
        const signal = AbortSignal.any([controller.signal, inspection.signal])
        const accessToken = await token(signal)
        const result = await fetchVertexQuota({ ...request, ...scope, token: accessToken, fetch, signal })
        signal.throwIfAborted()
        return result
      } catch (error) {
        return { status: 'error', message: vertexCredentialErrorMessage(error) ?? '无法读取 Vertex AI 配额，请检查应用默认凭据（ADC）与网络。' }
      } finally { clearTimeout(timer) }
    },
  }
  ctx.provide('antigravityVertexQuotas', quotas)
  ctx.provide('antigravityVertexPricing', { load: (refresh: boolean) => pricing.load(refresh) })
  ctx.plugin(AgYVertexService, {
    catalog: () => catalog,
    savedScope: () => settings.savedScope?.() ?? { project: settings.project()?.trim() ?? '', location: settings.location()?.trim() ?? '' },
    usage: usage.snapshot,
    authStatus,
    quotas: quotas.fetch,
    pricing: (refresh: boolean) => pricing.load(refresh),
  })
  let unregister: (() => void) | undefined
  const refresh = () => {
    const current = operationScope()
    if (lastScope !== current) {
      lastScope = current
      inspection.abort()
      inspection = new AbortController()
    }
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
      inspection.abort()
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
