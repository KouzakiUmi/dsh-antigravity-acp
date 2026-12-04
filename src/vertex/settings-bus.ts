import type { ModelOverride, VertexAuthMode } from '../settings.js'

export interface VertexSettingsBus {
  enabled(): boolean
  project(): string
  location(): string
  savedScope?(): { project: string; location: string }
  models(): readonly string[]
  modelSettings(): { modelOverrides?: Record<string, ModelOverride> }
  proxySettings(): { proxyUrl?: string; proxyBypass?: string }
  /** 服务账号密钥文件路径；空表示走 ADC 查找链。 */
  serviceAccountKey?(): string | undefined
  authMode?(): VertexAuthMode | undefined
  subscribe(listener: () => void): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    antigravityVertexSettings: VertexSettingsBus
  }
}
