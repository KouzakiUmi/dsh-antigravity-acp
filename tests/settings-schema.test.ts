import { isVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { describe, expect, it } from 'vitest'
import { Config, LIVE_SETTING_KEYS, liveHostConfig } from '../src/settings.js'
import type { ModelOverride } from '../src/settings.js'

describe('live settings schema and runtime references', () => {
  it('宿主提交即时引用后可读取下一次操作配置，同时保持已捕获快照不变', () => {
    const parsed = Config({ modelOverrides: { before: { enabled: false } }, proxyUrl: 'http://old:7890' })
    const config = liveHostConfig(parsed)
    const snapshot = { ...config }
    const next = Config({ modelOverrides: { after: { effort: 'high', target: 'gemini-3-pro-high' } }, proxyUrl: '', aistudioEnabled: true, aistudioCredentialRef: 'MY_KEY', proxyBypass: '*.internal' })
    for (const key of LIVE_SETTING_KEYS) {
      const beforeRef = parsed[key]
      const afterRef = next[key]
      expect(isVolatile(beforeRef)).toBe(true)
      expect(isVolatile(afterRef)).toBe(true)
      if (!isVolatile(beforeRef) || !isVolatile(afterRef)) throw new Error('Setting is not volatile: ' + key)
      // 与宿主 Loader 重整同一套引用提交原语，而不是 Fiber.update()（那会重启插件）。
      updateVolatile(beforeRef, afterRef)
      expect(parsed[key]).toBe(beforeRef)
    }
    expect(config).toMatchObject({ modelOverrides: { after: { effort: 'high', target: 'gemini-3-pro-high' } }, proxyUrl: '', aistudioEnabled: true, aistudioCredentialRef: 'MY_KEY', proxyBypass: '*.internal' })
    expect(snapshot.modelOverrides).toEqual({ before: { enabled: false } })
    expect(snapshot.proxyUrl).toBe('http://old:7890')
  })

  it('两个 provider 的开关默认关闭，代理字段默认留空', () => {
    const config = liveHostConfig(Config({}))
    expect(config.aistudioEnabled).toBe(false)
    expect(config.aistudioCredentialRef).toBe('AISTUDIO_API_KEY')
    // 代理字段没有默认值：留空即继承宿主代理环境。
    expect(config.proxyUrl).toBeUndefined()
    expect(config.proxyBypass).toBeUndefined()
    expect(config.modelOverrides).toEqual({})
  })

  it('Vertex 默认关闭并通过即时引用更新项目、区域和模型列表', () => {
    const parsed = Config({})
    const config = liveHostConfig(parsed)
    expect(config).toMatchObject({ vertexEnabled: false, vertexProject: '', vertexLocation: '', vertexModels: [] })
    const next = Config({ vertexEnabled: true, vertexProject: 'test-project', vertexLocation: 'us-central1', vertexModels: ['gemini-4-hydrogen'] })
    for (const key of ['vertexEnabled', 'vertexProject', 'vertexLocation', 'vertexModels'] as const) {
      const beforeRef = parsed[key]
      const afterRef = next[key]
      if (!isVolatile(beforeRef) || !isVolatile(afterRef)) throw new Error(`No live reference for ${key}`)
      updateVolatile(beforeRef, afterRef)
    }
    expect(config).toMatchObject({ vertexEnabled: true, vertexProject: 'test-project', vertexLocation: 'us-central1', vertexModels: ['gemini-4-hydrogen'] })
  })

  it('模型设置保留缺省和显式启用的区别，未知档位由 schema 拒绝', () => {
    expect(Config({ modelOverrides: { 'gemini-3-pro': { name: '自定义' }, 'aistudio-gemini-3-pro': { enabled: true } } }).modelOverrides.get()).toEqual({
      'gemini-3-pro': { name: '自定义' }, 'aistudio-gemini-3-pro': { enabled: true },
    })
    // 配置可能来自手写 JSON，档位拼错必须在装载期失败，不能静默退回默认档位。
    const mistyped = { modelOverrides: { 'gemini-3-pro': { effort: 'max' } } } as unknown as Parameters<typeof Config>[0]
    expect(() => Config(mistyped)).toThrow()
  })

  it('逐模型生成配置随 volatile 对象更新，保留缺省、零温度、空 stop 与两个独立档位', () => {
    const parsed = Config({ modelOverrides: { 'aistudio-neon': { enabled: true } } })
    const config = liveHostConfig(parsed)
    const before = config.modelOverrides
    const changed: ModelOverride = {
      contextWindow: 10_000_000,
      maxTokens: 1_000_000,
      temperature: 0,
      stop: [' a ', '\nEND'],
      supportsImage: false,
      effort: 'low',
      reasoningEffort: 'xhigh',
    }
    const next = Config({ modelOverrides: { 'aistudio-neon': changed, 'vertex-ai-other': { stop: [], reasoningEffort: 'minimal' } } })
    updateVolatile(parsed.modelOverrides, next.modelOverrides)
    expect(before).toEqual({ 'aistudio-neon': { enabled: true } })
    expect(config.modelOverrides).toEqual({ 'aistudio-neon': changed, 'vertex-ai-other': { stop: [], reasoningEffort: 'minimal' } })
  })

  it.each([
    { contextWindow: 0 }, { contextWindow: 1 }, { contextWindow: 10_000_001 }, { contextWindow: 1.5 },
    { maxTokens: -1 }, { maxTokens: 1_000_001 }, { maxTokens: '100' },
    { temperature: -0.1 }, { temperature: 2.1 }, { temperature: Infinity }, { temperature: NaN },
    { stop: [''] }, { stop: [' \n'] }, { stop: ['x'.repeat(257)] }, { stop: Array(6).fill('ok') }, { stop: [null] },
    { supportsImage: 'false' }, { reasoningEffort: 'max' }, { effort: 'xhigh' },
  ])('配置 schema 拒绝越界或非法的逐模型字段：%o', (row) => {
    const input = { modelOverrides: { sample: row } } as unknown as Parameters<typeof Config>[0]
    expect(() => Config(input)).toThrow()
  })

  it('已移除的 ACP / 代理 / 编排字段不再是即时字段，也不出现在默认配置里', () => {
    const removed = ['maxConcurrentSessions', 'queueTimeoutMs', 'agyCliPath', 'autoWarmup', 'binaryPath', 'autoDownload', 'extraArgs', 'acpVersion', 'requestTimeoutMs', 'handshakeTimeoutMs', 'authTimeoutMs', 'promptTimeoutMs', 'promptByteBudget', 'toolCatalogByteBudget', 'bridgeParkSettleMs', 'reuseSessions', 'resumeSessions', 'keepProcessAfterCancel', 'cancelGraceMs', 'idleRecycleMs', 'proxyMode', 'acpEnabled', 'cliQuotaEnabled', 'orchestrator', 'features'] as const
    const defaults = Config({}) as unknown as Record<string, unknown>
    for (const key of removed) {
      expect(LIVE_SETTING_KEYS).not.toContain(key)
      expect(defaults).not.toHaveProperty(key)
    }
  })
})