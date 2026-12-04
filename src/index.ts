/**
 * Cordis 插件入口（Host 行）：装配三条独立 provider 路由的设置总线与生命周期。
 *
 * 生成路由本身由各自的组件行注册（见 cordis.patch.yml）：
 * - `google-one-aistudio`：Gemini API key 直连 generativelanguage；
 * - `google-one-vertex`：标准 Vertex AI + Google ADC / 服务账号密钥；
 * - `google-one-colab`：Colab 工具组件（默认关闭）。
 *
 * 本文件只负责：把 volatile 配置投影成各组件行订阅的设置总线、在配置变化时
 * 通知它们刷新、并在卸载时逆序释放。不再 spawn 任何官方进程，也不持有登录态。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { InvocationDescriptor, TypertDisposer } from '@deepseek-ai/dsh-typert-protocol'
import { AGY_AISTUDIO_INVOCATIONS } from './aistudio/remote.js'
import { AGY_VERTEX_INVOCATIONS } from './vertex/remote.js'
import { ANTIGRAVITY_SETTINGS_INVOCATIONS, AntigravitySettingsRemote } from './antigravity/settings-remote.js'
import { createAistudioSettingsBus } from './aistudio/settings-bus.js'
import { resolveVertexScope } from './vertex/environment.js'
import type { VertexSettingsBus } from './vertex/settings-bus.js'
import { liveHostConfig } from './settings.js'
import type { AntigravityHostConfig, AntigravityPluginConfig } from './settings.js'

export { Config } from './settings.js'
export type { AntigravityHostConfig } from './settings.js'

// Loader is optional in headless compositions; its live-update event is scoped
// to the owning plugin fiber, so unrelated settings never invalidate our catalog.
declare module '@deepseek-ai/cordis' {
  interface Events {
    'loader/volatile-update'(paths: string[][]): void
  }
}

export const name = 'google-one'
export const inject = ['llm']

export function apply(ctx: Context, input: AntigravityPluginConfig): void {
  const config = liveHostConfig(input)
  ctx.plugin(AntigravitySettingsRemote)
  ctx.inject(['typert'], scope => {
    scope.effect(() => {
      const registrar = scope.get('typert') as { register(contribution: {
        package: string; face: 'host'; schemas: []; model: { services: []; events: []; objects: [] }
        invocations: readonly InvocationDescriptor[]
      }): TypertDisposer } | undefined
      if (typeof registrar?.register !== 'function') return () => {}
      return registrar.register({
        package: 'dsh-google-one', face: 'host', schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations: [...AGY_AISTUDIO_INVOCATIONS, ...AGY_VERTEX_INVOCATIONS, ...ANTIGRAVITY_SETTINGS_INVOCATIONS],
      })
    })
  })

  // ------------------------------------------------------------- AI Studio
  // aistudioEnabled / aistudioCredentialRef 只从 volatile 配置读；AI Studio 行订阅。
  const aistudioBus = createAistudioSettingsBus({
    enabled: () => config.aistudioEnabled,
    credentialRef: () => config.aistudioCredentialRef,
    modelSettings: () => ({ modelOverrides: config.modelOverrides }),
    proxySettings: () => ({ url: config.proxyUrl, bypass: config.proxyBypass }),
  })
  const unprovideAistudio = ctx.provide('antigravityAistudioSettings', aistudioBus)
  const unsubscribeAistudio = ctx.on('loader/volatile-update', (paths) => {
    const modelsChanged = paths.some(([key]) => key === 'modelOverrides')
    if (modelsChanged || paths.some(([key]) => key === 'aistudioEnabled' || key === 'aistudioCredentialRef')) aistudioBus.notify(modelsChanged)
  })

  // ------------------------------------------------------------- Vertex AI
  const disposeVertexSettings = provideVertexSettings(ctx, config)

  // cordis 4.x 的规范 dispose 挂点：generator effect，卸载时逆序执行。
  ctx.effect(function* () {
    yield () => { disposeVertexSettings(); unsubscribeAistudio(); unprovideAistudio() }
  }, 'google-one 生命周期清理')
}

function provideVertexSettings(ctx: Context, config: AntigravityHostConfig): () => void {
  const listeners = new Set<() => void>()
  const scope = () => resolveVertexScope(config.vertexProject, config.vertexLocation)
  const bus: VertexSettingsBus = {
    enabled: () => config.vertexEnabled === true,
    project: () => scope().project,
    location: () => scope().location,
    savedScope: () => ({ project: config.vertexProject?.trim() ?? '', location: config.vertexLocation?.trim() ?? '' }),
    models: () => config.vertexModels ?? [],
    modelSettings: () => ({ modelOverrides: config.modelOverrides }),
    proxySettings: () => ({ proxyUrl: config.proxyUrl, proxyBypass: config.proxyBypass }),
    serviceAccountKey: () => config.vertexServiceAccountKey?.trim() || undefined,
    authMode: () => config.vertexAuthMode,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const unprovide = ctx.provide('antigravityVertexSettings', bus)
  const keys = new Set(['vertexEnabled', 'vertexProject', 'vertexLocation', 'vertexModels', 'vertexAuthMode', 'vertexServiceAccountKey', 'modelOverrides', 'proxyUrl', 'proxyBypass'])
  const unsubscribe = ctx.on('loader/volatile-update', paths => {
    if (!paths.some(([key]) => key !== undefined && keys.has(key))) return
    for (const listener of [...listeners]) listener()
  })
  return () => { unsubscribe(); unprovide(); listeners.clear() }
}
