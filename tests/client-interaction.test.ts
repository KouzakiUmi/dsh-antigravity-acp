import { buildClientSource } from '../scripts/client-bundle.mjs'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, LIVE_SETTING_KEYS, liveHostConfig } from '../src/settings.js'

type SettingsDocument = { writable: boolean; namespaces: Array<{ ns: string; revision: number; value: Record<string, unknown> }> }

function document(value: Record<string, unknown> = {}, revision = 1, writable = true): SettingsDocument {
  return { writable, namespaces: [{ ns: 'google-one', revision, value }] }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const renderers: ReactTestRenderer[] = []
afterEach(async () => {
  await act(async () => { for (const renderer of renderers.splice(0)) renderer.unmount() })
  vi.useRealTimers()
})

/** Real React hooks and rerenders; only the DSH loader/transport and browser timers are substituted. */
function loadCard(viewportWidth = 1200, locale?: { getSnapshot(): { active: string }; subscribe(listener: () => void): () => void }) {
  let registration: { factory(require: (id: string) => unknown): { apply(ctx: unknown): void } } | undefined
  const components = new Map<string, React.ComponentType<Record<string, unknown>>>()
  const intervals = new Map<number, { callback: () => void; delay: number }>()
  let timerId = 0
  runInNewContext(buildClientSource(), {
    window: { __ModuleLoader__: { load: (value: typeof registration) => { registration = value } }, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} },
    document: { documentElement: { clientWidth: viewportWidth }, addEventListener: () => {}, removeEventListener: () => {} },
    navigator: locale ? { language: 'en-US' } : undefined,
    setInterval: (callback: () => void, delay: number) => { intervals.set(++timerId, { callback, delay }); return timerId },
    clearInterval: (id: number) => intervals.delete(id),
    setTimeout, clearTimeout,
    // 沿用测试进程的 Date：vi.setSystemTime 才能固定 client 的退役判定（vm 上下文默认有自己的内建 Date）。
    Date,
  })
  const slots = {
    inject: (_name: string, callback: () => void) => { callback(); return () => {} },
    register: (row: { id: string }, component: React.ComponentType<Record<string, unknown>>) => {
      components.set(row.id, component)
      return () => {}
    },
  }
  const ctx = {
    slots,
    locale,
    remote: { $mount: () => () => {} },
    // 设置页的目录 / 账户读取器仍按服务名短轮询等待 Host 挂载。
    get: (name: string) => name === 'remote.agyQuota' ? { models: async () => ({ status: 'ok', models: [] }) } : undefined,
    effect: (callback: () => unknown) => callback(),
    inject: (_names: string[], callback: (scope: unknown) => void) => callback(ctx),
  }
  registration!.factory(() => React).apply(ctx)
  return { Card: components.get('google-one')!, intervals }
}

function transport(initial = document()) {
  let current = initial
  let listener: ((namespace: string) => void) | undefined
  const describe = vi.fn(async () => current)
  const mutate = vi.fn(async (_namespace: string, _ops: unknown[], _revision: number) => ({ ok: true, value: undefined }))
  return {
    describe, mutate,
    remote: {
      settings: { describe, mutate },
      llm: { listProviders: async () => [{ id: 'antigravity-acp' }] },
      $on: (_event: string, callback: (namespace: string) => void) => { listener = callback; return () => { listener = undefined } },
    },
    change(next: SettingsDocument) { current = next; listener?.('google-one') },
    set(next: SettingsDocument) { current = next },
    notify() { listener?.('google-one') },
  }
}

async function mount(remote: unknown, control?: unknown, aistudioControl?: unknown, readVertexModels?: unknown, readVertexUsage?: unknown, readVertexQuotas?: unknown, readVertexPricing?: unknown, readVertexAuth?: unknown) {
  const { Card, intervals } = loadCard()
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(React.createElement(Card, { remote, control, aistudioControl, readVertexModels, readVertexUsage, readVertexQuotas, readVertexPricing, readVertexAuth })) })
  renderers.push(renderer)
  return { renderer, intervals }
}

function button(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  return renderer.root.findAllByType('button').find((node) => node.children.join('') === label || node.props['aria-label'] === label)!
}
function fieldInput(renderer: ReactTestRenderer, name: string): ReactTestInstance {
  return renderer.root.findByProps({ name })
}
/** 逐模型列表里某一行的控件。 */
function modelControl(renderer: ReactTestRenderer, kind: 'enabled' | 'effort' | 'target' | 'name', id: string): ReactTestInstance {
  return renderer.root.findByProps({ name: `model-${kind}-${id}` })
}
function renderedText(renderer: ReactTestRenderer): string { return JSON.stringify(renderer.toJSON()) }
function oauthLinks(renderer: ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAllByType('a').filter(node => node.props.href?.startsWith('https://accounts.google.com/'))
}

it('设置卡片跟随 DSH 语言，不因浏览器语言或界面切换丢失草稿', async () => {
  let snapshot = { active: 'zh' }
  const listeners = new Set<() => void>()
  const locale = {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const changeLocale = (active: string) => { snapshot = { active }; for (const listener of listeners) listener() }
  const { Card } = loadCard(1200, locale)
  const { remote, mutate } = transport(document({ vertexEnabled: true, vertexModels: ['gemini-4-hydrogen'] }))
  let card!: ReactTestRenderer
  await act(async () => { card = create(React.createElement(Card, { remote })) })
  renderers.push(card)
  const name = () => modelControl(card, 'name', 'vertex-ai-gemini-4-hydrogen')
  const labels = () => JSON.stringify(card.toJSON())
  expect(labels()).toContain('Google Cloud 项目')
  await act(async () => { name().props.onChange({ target: { value: '自定义名称' } }) })
  await act(async () => changeLocale('en'))
  expect(labels()).toContain('Google Cloud project')
  expect(name().props.value).toBe('自定义名称')
  await act(async () => changeLocale('ja'))
  expect(labels()).toContain('Google Cloud project')
  await act(async () => changeLocale('zh'))
  expect(labels()).toContain('Google Cloud 项目')
  expect(name().props.value).toBe('自定义名称')
  expect(mutate).not.toHaveBeenCalled()
  await act(async () => { card.unmount() })
  expect(listeners.size).toBe(0)
  renderers.splice(renderers.indexOf(card), 1)
})


describe('settings card with real React state and effects', () => {
  it('宿主读取悬挂时显示可重试错误，恢复后仍保留草稿', async () => {
    vi.useFakeTimers()
    const service = transport()
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { fieldInput(renderer, 'proxyUrl').props.onChange({ target: { value: 'http://127.0.0.1:7890' } }) })
    const stalled = deferred<SettingsDocument>()
    service.describe.mockReturnValueOnce(stalled.promise)
    const refresh = () => renderer.root.findByProps({ title: '重新读取配置并保留草稿' })
    await act(async () => { void refresh().props.onClick(); await vi.advanceTimersByTimeAsync(12_001) })
    expect(renderedText(renderer)).toContain('读取设置超时，请点击刷新重试。')
    expect(refresh().props.disabled).toBe(false)
    await act(async () => { await refresh().props.onClick() })
    expect(renderedText(renderer)).not.toContain('读取设置超时')
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://127.0.0.1:7890')
    await act(async () => { stalled.resolve(document({ proxyUrl: 'http://stale:7890' }, 99)) })
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://127.0.0.1:7890')
  })
  it('保存栏常驻顶部，只提供一个保存入口，编辑和撤销更新未保存计数', async () => {
    const service = transport(document())
    const { renderer } = await mount(service.remote)
    const bar = renderer.root.findByProps({ 'aria-label': '设置保存操作' })
    expect(bar.props.style).toMatchObject({ position: 'sticky', top: 0, display: 'none' })
    expect(bar.findAllByType('button').filter(node => node.children.join('') === '保存')).toHaveLength(1)
    expect(button(renderer, '保存').props.disabled).toBe(true)
    await act(async () => { fieldInput(renderer, 'proxyUrl').props.onChange({ target: { value: 'http://127.0.0.1:7890' } }) })
    expect(renderedText(renderer)).toContain('1 项未保存')
    expect(bar.props.style.display).toBe('grid')
    expect(button(renderer, '保存').props.disabled).toBe(false)
    await act(async () => { button(renderer, '撤销').props.onClick() })
    expect(renderedText(renderer)).not.toContain('项未保存')
    expect(button(renderer, '保存').props.disabled).toBe(true)
  })









  /** 目录桩：两个模型，供逐模型设置渲染。 */
  const catalog = () => ({ status: 'ok' as const, models: [
    { id: 'gemini-3-pro', name: 'Gemini 3 Pro', inputModalities: ['text', 'image'] },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet' },
  ] })
  const controlWith = (models: unknown = catalog(), account: Record<string, unknown> = { state: 'idle', message: 'ready' }) =>
    vi.fn(async (method: string) => method === 'account' ? account : models)
  /** 退役判定的固定时钟：GPT-OSS 120B（11-18）已过下线日，Argon / 3.8 Flash（11-30）尚未。 */
  const NOW = new Date(2026, 10, 26, 12, 0, 0)

  it('缺少设置 namespace 时解释禁用原因，宿主恢复后重新启用控件', async () => {
    const service = transport({ writable: true, namespaces: [] })
    const { renderer } = await mount(service.remote)
    expect(fieldInput(renderer, 'proxyUrl').props.disabled).toBe(true)
    expect(renderedText(renderer)).toContain('尚未提供 Google One 的可编辑设置')
    await act(async () => { service.change(document({ proxyUrl: 'http://restored:7890' })) })
    expect(fieldInput(renderer, 'proxyUrl').props.disabled).toBe(false)
    expect(renderedText(renderer)).not.toContain('尚未提供 Google One 的可编辑设置')
  })

  it('respects read-only settings instead of offering a save that will fail', async () => {
    const service = transport(document({ proxyUrl: 'http://old:7890', vertexEnabled: true, vertexModels: ['gemini-3-pro'] }, 1, false))
    const { renderer } = await mount(service.remote, controlWith())
    expect(fieldInput(renderer, 'proxyUrl').props.disabled).toBe(true)
    expect(modelControl(renderer, 'enabled', 'vertex-ai-gemini-3-pro').props.disabled).toBe(true)
    expect(button(renderer, '保存').props.disabled).toBe(true)
    expect(renderedText(renderer)).toContain('只读设置')
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate).not.toHaveBeenCalled()
  })

  it('preserves edited fields and merges untouched fields after an external update', async () => {
    const id = 'vertex-ai-gemini-3-pro'
    const service = transport(document({ proxyUrl: 'http://old:7890', vertexEnabled: true, vertexModels: ['gemini-3-pro'], modelOverrides: { [id]: { target: 'official-pro' } } }))
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { modelControl(renderer, 'target', id).props.onChange({ target: { value: 'custom-target' } }) })
    // 外部同时改了代理和同一个模型的官方 ID：草稿里的映射必须保留并提示冲突。
    await act(async () => { service.change(document({ proxyUrl: 'http://new:7890', vertexEnabled: true, vertexModels: ['gemini-3-pro'], modelOverrides: { [id]: { target: 'server-target' } } }, 2)) })
    expect(modelControl(renderer, 'target', id).props.value).toBe('custom-target')
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://new:7890')
    expect(renderedText(renderer)).toContain('已保留你的输入')
    expect(renderedText(renderer)).toContain('模型列表设置')
    expect(renderedText(renderer)).toContain('1 项未保存')
    expect(button(renderer, '保存').props.disabled).toBe(false)
  })

  it('ignores an old settings request that resolves after the latest revision', async () => {
    const service = transport()
    const first = deferred<SettingsDocument>()
    service.describe.mockImplementationOnce(() => first.promise)
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { service.change(document({ proxyUrl: 'http://latest:7890' }, 3)) })
    await act(async () => { first.resolve(document({ proxyUrl: 'http://stale:7890' }, 1)) })
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://latest:7890')
    expect(button(renderer, '保存').props.disabled).toBe(true)
  })

  it('can discard a conflicted draft and restore the latest server settings', async () => {
    const id = 'vertex-ai-gemini-3-pro'
    const service = transport(document({ vertexEnabled: true, vertexModels: ['gemini-3-pro'], modelOverrides: { [id]: { target: 'draft-target' } } }))
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { modelControl(renderer, 'target', id).props.onChange({ target: { value: 'custom-target' } }) })
    await act(async () => { service.change(document({ vertexEnabled: true, vertexModels: ['gemini-3-pro'], modelOverrides: { [id]: { target: 'server-target' } } }, 2)) })
    await act(async () => { button(renderer, '撤销').props.onClick() })
    expect(modelControl(renderer, 'target', id).props.value).toBe('server-target')
    expect(button(renderer, '保存').props.disabled).toBe(true)
    expect(renderedText(renderer)).not.toContain('其他位置更新了以下设置')
    expect(service.mutate).not.toHaveBeenCalled()
  })

  it('serializes save clicks and submits only edited fields, including a cleared value', async () => {
    const service = transport(document({ proxyUrl: 'http://proxy:7890' }))
    const saved = deferred<{ ok: boolean; value: undefined }>()
    service.mutate.mockImplementationOnce(() => saved.promise)
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { fieldInput(renderer, 'proxyUrl').props.onChange({ target: { value: '' } }) })
    const save = button(renderer, '保存').props.onClick as () => Promise<void>
    await act(async () => { void save(); void save() })
    expect(service.mutate).toHaveBeenCalledTimes(1)
    expect(service.mutate).toHaveBeenCalledWith('google-one', [{ op: 'set', path: ['proxyUrl'], value: '' }], 1)
    expect(button(renderer, '保存中…').props.disabled).toBe(true)
    expect(fieldInput(renderer, 'proxyUrl').props.disabled).toBe(true)
    await act(async () => {
      service.change(document({ proxyUrl: '' }, 2))
      saved.resolve({ ok: true, value: undefined })
    })
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('')
    expect(button(renderer, '保存').props.disabled).toBe(true)
    expect(renderedText(renderer)).not.toContain('项未保存的修改')
  })

  it('preserves the draft and refreshes the revision after a rejected mutation', async () => {
    const service = transport(document({ proxyUrl: 'http://old:7890' }))
    service.mutate.mockRejectedValueOnce(new Error('revision conflict'))
    const { renderer } = await mount(service.remote, controlWith())
    await act(async () => { fieldInput(renderer, 'proxyUrl').props.onChange({ target: { value: 'http://mine:7890' } }) })
    service.set(document({ proxyUrl: 'http://other:7890' }, 2))
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://mine:7890')
    expect(renderedText(renderer)).toContain('revision conflict')
    expect(renderedText(renderer)).toContain('已保留你的输入')
    expect(button(renderer, '保存').props.disabled).toBe(false)
    service.set(document({ proxyUrl: 'http://mine:7890' }, 3))
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate.mock.calls[1]?.[2]).toBe(2)
  })

  it('设置加载与保存不等待独立 provider 注册查询', async () => {
    const service = transport(document({ aistudioEnabled: false }))
    const providers = deferred<{ id: string }[]>()
    const remote = { ...service.remote, llm: { listProviders: () => providers.promise } }
    const { renderer } = await mount(remote)
    const enabled = fieldInput(renderer, 'aistudioEnabled')
    expect(enabled.props.disabled).toBe(false)
    await act(async () => { enabled.props.onChange({ target: { checked: true } }) })
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate).toHaveBeenCalledWith('google-one', [{ op: 'set', path: ['aistudioEnabled'], value: true }], 1)
    await act(async () => { providers.resolve([{ id: 'antigravity-acp' }]) })
  })

  it('AI Studio 同引用换 key 成功后立即隐藏旧目录与掩码，待新结果再展示', async () => {
    const service = transport(document({ aistudioEnabled: true }))
    const newModels = deferred<unknown>()
    const newKey = deferred<unknown>()
    let changed = false
    const control = vi.fn(async (method: string) => {
      if (method === 'models') return changed ? newModels.promise : { status: 'ok', models: [{ id: 'aistudio-gemini-4-old', name: 'Old model' }] }
      if (method === 'keyStatus') return changed ? newKey.promise : { status: 'ok', configured: true, writable: true, masked: 'old-mask' }
      if (method === 'setKey') { changed = true; return { status: 'ok' } }
      return { status: 'unconfigured' }
    })
    const { renderer } = await mount(service.remote, undefined, control)
    await act(async () => { button(renderer, 'AI Studio').props.onClick() })
    const current = () => JSON.stringify(renderer.toJSON())
    expect(current()).toContain('4 Old')
    expect(current()).toContain('old-mask')
    const keyInput = renderer.root.findByProps({ 'aria-label': 'AI Studio API key' })
    await act(async () => { keyInput.props.onChange({ target: { value: 'synthetic-new-key' } }) })
    await act(async () => { button(renderer, '保存 key').props.onClick() })
    expect(current()).not.toContain('4 Old')
    expect(current()).not.toContain('old-mask')
    expect(control).toHaveBeenCalledWith('models', { force: true })
    await act(async () => {
      newModels.resolve({ status: 'ok', models: [{ id: 'aistudio-gemini-4-new', name: 'Fresh model' }] })
      newKey.resolve({ status: 'ok', configured: true, writable: true, masked: 'new-mask' })
    })
    expect(current()).toContain('4 New')
    expect(current()).toContain('new-mask')
  })

  it('AI Studio Tab：独立模型表隐藏思考档、显示名覆盖生效，手动 key 经 setKey 写入', async () => {
    const service = transport(document({ aistudioEnabled: true, aistudioCredentialRef: 'AISTUDIO_API_KEY', modelOverrides: { 'aistudio-gemini-3-pro': { name: 'Gemini 3 Pro（长）' } } }))
    const control = vi.fn(async (method: string) => method === 'account' ? { state: 'idle', message: 'ready' } : { status: 'ok', models: [] })
    const aistudioControl = vi.fn(async (method: string) => {
      if (method === 'models') return { status: 'ok', models: [
        { id: 'aistudio-gemini-3.8-flash', name: 'Gemini 3.8 Flash', inputModalities: ['text'], contextWindow: 1048576 },
        { id: 'aistudio-gemini-3-pro', name: 'Gemini 3 Pro', inputModalities: ['text'] },
      ] }
      if (method === 'keyStatus') return { status: 'ok', configured: true, writable: true, masked: 'AIza…xxxx' }
      if (method === 'setKey') return { status: 'ok' }
      return undefined
    })
    const { renderer } = await mount(service.remote, control, aistudioControl)
    await act(async () => { await button(renderer, 'AI Studio').props.onClick() })
    await act(async () => {})
    // 独立模型表：aistudio- 目录行在场，显示名覆盖生效。
    expect(modelControl(renderer, 'enabled', 'aistudio-gemini-3.8-flash')).toBeDefined()
    expect(modelControl(renderer, 'name', 'aistudio-gemini-3-pro').props.value).toBe('Gemini 3 Pro（长）')
    // 首期不映射思考档：AI Studio 行无 effort 选择器。
    expect(renderer.root.findAllByProps({ name: 'model-effort-aistudio-gemini-3.8-flash' })).toHaveLength(0)
    // 掩码状态显示已配置。
    expect(renderedText(renderer)).toContain('已配置')
    // 手动 key 写入：密码框输入 + 保存 → setKey（只写不回显）。
    const keyInput = renderer.root.findByProps({ 'aria-label': 'AI Studio API key' })
    await act(async () => { keyInput.props.onChange({ target: { value: 'AIzaSyNEWKEY123' } }) })
    await act(async () => { await button(renderer, '保存 key').props.onClick() })
    expect(aistudioControl).toHaveBeenCalledWith('setKey', { value: 'AIzaSyNEWKEY123' })
  })

  it('原生 Google 参数区分两条线路；保存独立覆盖并展示兼容信息', async () => {
    const ai = 'aistudio-gemini-4-hydrogen'
    const vertex = 'vertex-ai-gemini-4-hydrogen'
    const service = transport(document({ aistudioEnabled: true, vertexEnabled: true, vertexModels: ['gemini-4-hydrogen'] }))
    const aistudio = vi.fn(async (method: string) => method === 'models' ? { status: 'ok', models: [
      { id: ai, name: 'Hydrogen', inputModalities: ['text'], compat: { wireModel: 'gemini-4-hydrogen', protocolMaxOutputTokens: 32000 } },
    ] } : { status: 'ok', configured: true })
    const { renderer } = await mount(service.remote, controlWith(), aistudio)
    await act(async () => { button(renderer, 'AI Studio').props.onClick() })
    const field = (name: string, id: string) => renderer.root.find(node => typeof node.type === 'string' && node.props.name === `model-${name}-${id}`)
    expect(renderedText(renderer)).toContain('Google GenerateContent')
    expect(field('maxTokens', ai).props.max).toBe(32000)
    expect(field('reasoningEffort', ai).findAllByType('option').map(option => option.props.value)).toContain('xhigh')
    expect(field('reasoningEffort', vertex).findAllByType('option').map(option => option.props.value)).not.toContain('xhigh')
    await act(async () => {
      field('reasoningEffort', ai).props.onChange({ target: { value: 'xhigh' } })
      field('maxTokens', vertex).props.onChange({ target: { value: '2048' } })
      field('stop', vertex).props.onBlur({ target: { value: 'done\nend' } })
    })
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate.mock.calls[0]![1]).toEqual([{ op: 'set', path: ['modelOverrides'], value: {
      [ai]: { reasoningEffort: 'xhigh' }, [vertex]: { maxTokens: 2048, stop: ['done', 'end'] },
    } }])
  })

  it('Vertex AI 使用独立目录，将模型列表和逐模型设置一同保存', async () => {
    const id = 'vertex-ai-gemini-4-hydrogen'
    const service = transport(document({ vertexEnabled: true, vertexProject: 'example-project', vertexLocation: 'global',
      vertexModels: ['gemini-4-hydrogen'], modelOverrides: { [id]: { name: 'Hydrogen on Vertex' } } }))
    const { renderer } = await mount(service.remote, controlWith(), undefined, async () => ({ status: 'ok', ids: ['gemini-4-neon'] }))
    const vertex = renderer.root.findByProps({ id: button(renderer, 'Vertex AI').props['aria-controls'] })
    await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
    expect(vertex.props.style.display).toBe('flex')
    expect(modelControl(renderer, 'enabled', id).props.checked).toBe(true)
    expect(modelControl(renderer, 'name', id).props.value).toBe('Hydrogen on Vertex')
    expect(renderer.root.findAllByProps({ name: 'model-effort-' + id })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ name: 'vertexModels' })).toHaveLength(0)
    await act(async () => { await button(renderer, '拉取模型').props.onClick() })
    await act(async () => { modelControl(renderer, 'enabled', id).props.onChange({ target: { checked: false } }) })
    expect(modelControl(renderer, 'enabled', 'vertex-ai-gemini-4-neon').props.checked).toBe(true)
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate.mock.calls[0]![1]).toEqual(expect.arrayContaining([
      { op: 'set', path: ['vertexModels'], value: ['gemini-4-hydrogen', 'gemini-4-neon'] },
      { op: 'set', path: ['modelOverrides'], value: { [id]: { enabled: false, name: 'Hydrogen on Vertex' } } },
    ]))
  })

  it.each(['aistudio', 'vertex'])('模型表规则适用于 %s，按启用排序并保留原行实例', async (route) => {
    const prefix = route === 'aistudio' ? 'aistudio-' : 'vertex-ai-'
    const old = 'gemini-2.5-flash'
    const manual = 'gemini-2.0-pro'
    const fresh = 'gemini-4-flash-lite'
    const hidden = 'gemini-4-pro'
    const nonchat = 'gemini-4-image'
    const supplemental = 'gemini-4-embedding'
    const models = [old, manual, fresh, hidden, nonchat].map(id => ({ id: prefix + id, name: prefix + id }))
    const service = transport(document({ aistudioEnabled: route === 'aistudio', vertexEnabled: route === 'vertex',
      vertexModels: [old, manual, fresh, hidden, nonchat], modelOverrides: {
        [prefix + manual]: { enabled: true, name: 'Chosen legacy' }, [prefix + hidden]: { enabled: false }, [prefix + supplemental]: { enabled: true },
      } }))
    const aistudioControl = async (method: string) => method === 'models' ? { status: 'ok', models } : { status: 'ok', configured: true, writable: true }
    const control = controlWith()
    const { renderer } = await mount(service.remote, control, aistudioControl)
    const page = renderer.root.findByProps({ id: button(renderer, route === 'aistudio' ? 'AI Studio' : 'Vertex AI').props['aria-controls'] })
    const toggles = () => page.findAllByType('input').filter(node => String(node.props.name).startsWith('model-enabled-'))
    expect(toggles().slice(0, 2).map(node => node.props.name)).toEqual([`model-enabled-${prefix + manual}`, `model-enabled-${prefix + fresh}`])
    expect(toggles().find(node => node.props.name === `model-enabled-${prefix + fresh}`)?.props['aria-label']).toBe('4 Flash-Lite')
    expect(toggles().map(node => node.props.name)).not.toContain(`model-enabled-${prefix + nonchat}`)
    expect(toggles().map(node => node.props.name)).not.toContain(`model-enabled-${prefix + supplemental}`)
    expect(page.findAllByProps({ className: 'agy-model-legacy' }).length).toBeGreaterThanOrEqual(2)
    const oldToggle = page.findByProps({ name: `model-enabled-${prefix + old}` })
    const oldInput = page.findByProps({ name: `model-name-${prefix + old}` })
    expect(oldToggle.props.checked).toBe(false)
    const doc = { activeElement: null as object | null, body: {} }
    const focused = { isConnected: true, ownerDocument: doc, focus: vi.fn() }
    doc.activeElement = focused
    await act(async () => {
      oldToggle.props.onChange({ currentTarget: focused, target: { checked: true } })
      doc.activeElement = doc.body
    })
    expect(focused.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(toggles()[0]).toBe(oldToggle)
    expect(page.findByProps({ name: `model-name-${prefix + old}` })).toBe(oldInput)
    await act(async () => { page.findByProps({ 'aria-label': '搜索模型' }).props.onChange({ target: { value: 'Chosen legacy' } }) })
    expect(toggles().map(node => node.props.name)).toEqual([`model-enabled-${prefix + manual}`])
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate.mock.calls[0]![1]).toEqual([{ op: 'set', path: ['modelOverrides'], value: {
      [prefix + old]: { enabled: true }, [prefix + manual]: { enabled: true, name: 'Chosen legacy' },
      [prefix + hidden]: { enabled: false }, [prefix + supplemental]: { enabled: true },
    } }])
  })

  it('模型离开当前筛选时把焦点移到下一项或筛选控件', async () => {
    const service = transport(document({ vertexEnabled: true, vertexModels: ['gemini-4-hydrogen', 'gemini-4-neon'] }))
    const { Card } = loadCard()
    const doc = { body: {}, activeElement: null as object | null }
    const first = { isConnected: true, ownerDocument: doc, focus: vi.fn() }
    const next = { isConnected: true, ownerDocument: doc, focus: vi.fn() }
    const filter = { focus: vi.fn() }
    const list = { querySelectorAll: () => [first, next].filter(item => item.isConnected) }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(React.createElement(Card, { remote: service.remote }), { createNodeMock: node => {
        if (node.props.role === 'list') return list
        if (node.props['aria-label'] === '筛选模型') return filter
        return null
      } })
    })
    renderers.push(renderer)
    await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
    const page = renderer.root.findByProps({ id: button(renderer, 'Vertex AI').props['aria-controls'] })
    await act(async () => { page.findByProps({ 'aria-label': '筛选模型' }).props.onChange({ target: { value: 'enabled' } }) })
    expect(button(renderer, '隐藏筛选结果').props.disabled).toBe(false)
    for (const [id, node] of [['hydrogen', first], ['neon', next]] as const) {
      doc.activeElement = node
      await act(async () => {
        modelControl(renderer, 'enabled', `vertex-ai-gemini-4-${id}`).props.onChange({ currentTarget: node, target: { checked: false } })
        node.isConnected = false
        doc.activeElement = doc.body
      })
      expect(page.findAllByProps({ name: `model-enabled-vertex-ai-gemini-4-${id}` })).toHaveLength(0)
    }
    expect(next.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(filter.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(button(renderer, '隐藏筛选结果').props.disabled).toBe(true)
  })

  it('Vertex 拉取不自动调用、不自动保存；空范围可拉取并保留已有模型', async () => {
    const service = transport(document({ vertexModels: ['gemini-manual'], modelOverrides: { 'vertex-ai-gemini-manual': { name: 'Custom' } } }))
    const pending = deferred<unknown>()
    const read = vi.fn().mockReturnValue(pending.promise)
      .mockResolvedValueOnce({ status: 'error', message: 'AUTH: test ADC unavailable' })
      .mockResolvedValueOnce({ status: 'ok', ids: [] })
    const { renderer } = await mount(service.remote, undefined, undefined, read)
    await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
    expect(read).not.toHaveBeenCalled()
    expect(fieldInput(renderer, 'vertexLocation').props.value).toBe('')
    expect(button(renderer, '拉取模型').props.disabled).toBe(false)
    await act(async () => { await button(renderer, '拉取模型').props.onClick() })
    expect(renderedText(renderer)).toContain('AUTH: test ADC unavailable')
    await act(async () => { await button(renderer, '拉取模型').props.onClick() })
    expect(renderedText(renderer)).toContain('发布商目录未返回 Gemini 模型。')
    expect(modelControl(renderer, 'name', 'vertex-ai-gemini-manual').props.value).toBe('Custom')
    await act(async () => { void button(renderer, '拉取模型').props.onClick() })
    expect(button(renderer, '拉取模型').props.disabled).toBe(true)
    await act(async () => { pending.resolve({ status: 'ok', ids: [' gemini-catalog ', 'gemini-catalog', 'gemini-manual', 'invalid'] }) })
    expect(modelControl(renderer, 'enabled', 'vertex-ai-gemini-catalog')).toBeDefined()
    expect(modelControl(renderer, 'name', 'vertex-ai-gemini-manual').props.value).toBe('Custom')
    expect(service.mutate).not.toHaveBeenCalled()
    expect(read.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ project: '', location: '' }]))
    await act(async () => { await button(renderer, '保存').props.onClick() })
    expect(service.mutate).toHaveBeenCalledWith('google-one', [{ op: 'set', path: ['vertexModels'], value: ['gemini-manual', 'gemini-catalog'] }], 1)
  })

  it('Vertex 用量面板渲染本地 token、费用估算与配额', async () => {
    const service = transport(document({ vertexEnabled: true, vertexProject: 'fixture-project', vertexLocation: 'global', vertexModels: ['gemini-3.7-flash'] }))
    const counts = { requests: 2, inputTokens: 1000, outputTokens: 500, reasoningTokens: 100, totalTokens: 1600, reportedRequests: 1 }
    const usage = {
      status: 'ok', pacificDay: '2026-11-29', since: '2026-11-29T00:00:00.000Z', minute: counts, today: counts,
      models: [{ model: 'gemini-3.7-flash', minute: counts, today: counts }],
      cost: { currency: 'USD', total: 0.012, models: [{ model: 'gemini-3.7-flash', cost: 0.012 }], missing: [] },
      last429: { at: '2026-11-29T12:00:00.000Z', source: 'http', model: 'gemini-3.7-flash', retryAfterMs: 2500, quotaId: '/min/project/base_model', quotaValue: '600' },
    }
    const quotas = {
      status: 'ok', fetchedAt: '2026-11-29T12:00:00.000Z',
      metrics: [{ metric: 'aiplatform.googleapis.com/global_generate_content_requests_per_minute_per_project_per_base_model', displayName: 'Global generate content requests', unit: '1/min/{project}/{base_model}', limits: [{ value: 600 }, { value: 600, dimensions: { base_model: 'gemini-3.7-flash-qcd' } }] }],
      usage: [],
    }
    const pricing = { status: 'ok', fetchedAt: '2026-11-29T12:00:00.000Z', currency: 'USD', source: 'cache', models: {} }
    const { renderer } = await mount(service.remote, undefined, undefined, vi.fn(async () => ({ status: 'ok', ids: ['gemini-3.7-flash'] })), vi.fn(async () => usage), vi.fn(async () => quotas), vi.fn(async () => pricing))
    await act(async () => { await button(renderer, 'Vertex AI').props.onClick() })
    await act(async () => { button(renderer, '查看 Vertex AI 用量与配额').props.onClick() })
    const text = renderedText(renderer)
    for (const expected of ['用量、配额与费用估算', 'gemini-3.7-flash', '今日费用估算', '$0.01', '配额限额（Service Usage）', 'Global generate content requests', 'gemini-3.7-flash-qcd: 600', 'Cloud Monitoring 未返回配额用量数据', '最近一次 429', '/min/project/base_model']) {
      expect(text).toContain(expected)
    }
  })

  it('Vertex 范围编辑后禁止拉取并丢弃旧结果，已保存的新范围可重新拉取', async () => {
    const initial = { vertexProject: 'old-project', vertexLocation: 'global', vertexModels: ['gemini-manual'] }
    const service = transport(document(initial))
    const old = deferred<unknown>()
    const read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ status: 'ok', ids: ['gemini-fresh'] })
    const { renderer } = await mount(service.remote, undefined, undefined, read)
    await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
    await act(async () => { void button(renderer, '拉取模型').props.onClick() })
    await act(async () => { fieldInput(renderer, 'vertexLocation').props.onChange({ target: { value: 'us-central1' } }) })
    expect(button(renderer, '拉取模型').props.disabled).toBe(true)
    expect(renderedText(renderer)).toContain('请先保存连接设置，再拉取模型。')
    service.set(document({ ...initial, vertexLocation: 'us-central1' }, 2))
    await act(async () => { await button(renderer, '保存').props.onClick() })
    await act(async () => { await button(renderer, '拉取模型').props.onClick() })
    await act(async () => { old.resolve({ status: 'ok', ids: ['gemini-stale'] }) })
    expect(modelControl(renderer, 'enabled', 'vertex-ai-gemini-manual')).toBeDefined()
    expect(modelControl(renderer, 'enabled', 'vertex-ai-gemini-fresh')).toBeDefined()
    expect(renderer.root.findAllByProps({ name: 'model-enabled-vertex-ai-gemini-stale' })).toHaveLength(0)
    expect(read.mock.calls).toEqual([[{ project: 'old-project', location: 'global' }], [{ project: 'old-project', location: 'us-central1' }]])
  })

  it('AI Studio 本地用量显示窗口、0 与未知、最近 429 和官方链接，轮换时丢弃旧返回', async () => {
    const settings = transport(document({ aistudioEnabled: true }))
    const old = deferred<unknown>()
    const sample = {
      status: 'ok', pacificDay: '2026-11-27', minuteTruncated: false,
      minute: { requests: 1, inputTokens: null, reportedRequests: 0 },
      today: { requests: 2, inputTokens: 0, reportedRequests: 1 }, models: [],
      last429: { at: '2026-11-27T12:00:00.000Z', source: 'sse', model: 'gemini-4-argon', retryAfterMs: 1250 },
    }
    let reads = 0
    const control = vi.fn(async (method: string) => {
      if (method === 'usage') {
        reads++
        if (reads === 2) return old.promise
        return reads === 1 ? sample : { status: 'unconfigured' }
      }
      return method === 'keyStatus' ? { status: 'ok', configured: true, writable: true } : { status: 'ok', models: [] }
    })
    const { renderer } = await mount(settings.remote, undefined, control)
    expect(reads).toBe(0)
    await act(async () => { button(renderer, '查看 AI Studio 用量').props.onClick() })
    expect(reads).toBe(1)
    await act(async () => { await button(renderer, 'AI Studio').props.onClick() })
    const current = () => JSON.stringify(renderer.toJSON())
    for (const text of ['最近 1 分钟', 'Pacific 今日（2026-11-27）', '上游输入 token 未报告', '0 输入 token', 'SSE · gemini-4-argon', '1.25 秒', 'https://aistudio.google.com/rate-limit', 'https://aistudio.google.com/usage']) expect(current()).toContain(text)
    await act(async () => { void renderer.root.findByProps({ 'aria-label': '刷新 AI Studio 本地用量' }).props.onClick() })
    await act(async () => { settings.change(document({ aistudioEnabled: true, aistudioCredentialRef: 'NEW_KEY' }, 2)) })
    await act(async () => { old.resolve(sample) })
    expect(current()).toContain('配置 API key 后即可查看本地用量。')
    expect(current()).not.toContain('SSE · gemini-4-argon')
  })

  it('AI Studio 凭据引用变化会刷新目录和掩码，并丢弃旧响应', async () => {
    const settings = transport(document({ aistudioEnabled: true, aistudioCredentialRef: 'OLD_KEY' }))
    const oldModels = deferred<unknown>()
    const oldKey = deferred<unknown>()
    let changed = false
    const control = vi.fn(async (method: string) => {
      if (method === 'keyStatus') return changed ? { status: 'ok', configured: true, writable: true, masked: 'new-mask' } : oldKey.promise
      if (method === 'models') return changed ? { status: 'ok', models: [{ id: 'aistudio-gemini-4-new', name: 'Fresh model' }] } : oldModels.promise
      return { status: 'unconfigured' }
    })
    const { renderer } = await mount(settings.remote, undefined, control)
    await act(async () => { button(renderer, 'AI Studio').props.onClick() })
    expect(control.mock.calls.some(([method]) => method === 'models')).toBe(false)
    await act(async () => { void button(renderer, '刷新 AI Studio 模型目录').props.onClick() })
    const reads = control.mock.calls.length
    changed = true
    await act(async () => { settings.change(document({ aistudioEnabled: true, aistudioCredentialRef: 'NEW_KEY' }, 2)) })
    expect(control.mock.calls.slice(reads).map(([method]) => method)).toEqual(expect.arrayContaining(['models', 'keyStatus']))
    await act(async () => {
      oldModels.resolve({ status: 'ok', models: [{ id: 'aistudio-gemini-4-old', name: 'Old model' }] })
      oldKey.resolve({ status: 'ok', configured: true, writable: true, masked: 'old-mask' })
    })
    const rendered = JSON.stringify(renderer.toJSON())
    expect(rendered).toContain('4 New')
    expect(rendered).toContain('new-mask')
    expect(rendered).not.toContain('4 Old')
    expect(rendered).not.toContain('old-mask')
  })

  it('AI Studio 默认仅 4 系开启、启用置顶、显式启用非 4 系落盘', async () => {
    const service = transport(document({ aistudioEnabled: true }))
    const control = vi.fn(async (method: string) => method === 'account' ? { state: 'idle', message: 'ready' } : { status: 'ok', models: [] })
    const aistudioControl = vi.fn(async (method: string) => {
      if (method === 'models') return { status: 'ok', models: [
        { id: 'aistudio-gemini-3.8-flash', name: 'Gemini 3.8 Flash', inputModalities: ['text'] },
        { id: 'aistudio-gemini-4-argon', name: 'Gemini 4 Argon', inputModalities: ['text'] },
        { id: 'aistudio-gemini-2.5-flash', name: 'Gemini 2.5 Flash', inputModalities: ['text'] },
      ] }
      if (method === 'keyStatus') return { status: 'ok', configured: true, writable: true }
      return { status: 'ok' }
    })
    const { renderer } = await mount(service.remote, control, aistudioControl)
    await act(async () => { await button(renderer, 'AI Studio').props.onClick() })
    await act(async () => {})
    const toggles = renderer.root.findAllByProps({ type: 'checkbox' }).filter(node => String(node.props.name).startsWith('model-enabled-aistudio-'))
    // 启用置顶：4 系排第一。
    expect(toggles[0]!.props.name).toBe('model-enabled-aistudio-gemini-4-argon')
    const byId = new Map(toggles.map(node => [node.props.name, node]))
    expect(byId.get('model-enabled-aistudio-gemini-4-argon')!.props.checked).toBe(true)
    expect(byId.get('model-enabled-aistudio-gemini-3.8-flash')!.props.checked).toBe(false)
    expect(byId.get('model-enabled-aistudio-gemini-2.5-flash')!.props.checked).toBe(false)
    // 显式启用非 4 系 → 保存落盘 enabled:true（默认关闭模型的启用必须落盘）。
    await act(async () => { byId.get('model-enabled-aistudio-gemini-3.8-flash')!.props.onChange({ target: { checked: true } }) })
    await act(async () => { await button(renderer, '保存').props.onClick() })
    const ops = service.mutate.mock.calls.at(-1)![1] as Array<{ path: string[]; value: Record<string, unknown> }>
    const overrides = ops.find(op => op.path[0] === 'modelOverrides')!.value
    expect(overrides['aistudio-gemini-3.8-flash']).toMatchObject({ enabled: true })
    // 4 系默认开启不写 enabled:true（默认值不落盘）。
    expect(overrides['aistudio-gemini-4-argon']).toBeUndefined()
  })
})

it('AUDIT: registered AI Studio must not show route unregistered', async () => {
  const service = transport(document({ aistudioEnabled: true }))
  service.remote.llm.listProviders = async () => [{ id: 'aistudio' }]
  const { renderer } = await mount(service.remote)
  expect(renderedText(renderer)).toContain('AI Studio · 已注册')
  expect(renderedText(renderer)).not.toContain('路由未注册')
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  expect(renderedText(renderer)).toContain('Vertex AI · 已关闭')
})

it('distinguishes checking, unavailable, missing and read-only AI Studio credentials', async () => {
  const service = transport(document({}))
  const key = deferred<unknown>()
  const readStatus = vi.fn()
    .mockReturnValueOnce(key.promise)
    .mockResolvedValueOnce({ status: 'ok', configured: false, writable: true })
    .mockResolvedValue({ status: 'ok', configured: true, writable: false, masked: '••••1234', source: 'env' })
  const control = vi.fn(async (method: string) => method === 'keyStatus' ? readStatus() : { status: 'ok', models: [] })
  const { renderer } = await mount(service.remote, undefined, control)
  expect(readStatus.mock.calls).toEqual([[]])
  expect(renderedText(renderer)).toContain('正在读取凭据状态')
  expect(renderedText(renderer)).not.toContain('尚未配置 API key')
  await act(async () => { key.reject(new Error('private storage detail')) })
  expect(renderedText(renderer)).toContain('无法读取凭据状态')
  expect(renderedText(renderer)).not.toContain('private storage detail')
  await act(async () => { await button(renderer, '重查凭据').props.onClick() })
  expect(renderedText(renderer)).toContain('尚未配置 API key')
  expect(button(renderer, '刷新 AI Studio 模型目录').props.disabled).toBe(true)
  expect(control.mock.calls.map(([method]) => method)).not.toContain('models')
  await act(async () => { fieldInput(renderer, 'aistudioCredentialRef').props.onChange({ target: { value: 'NEW_REF' } }) })
  expect(renderedText(renderer)).toContain('请先保存凭据引用名')
  expect(button(renderer, '保存 key').props.disabled).toBe(true)
  service.set(document({ aistudioCredentialRef: 'NEW_REF' }, 2))
  await act(async () => { await button(renderer, '保存').props.onClick() })
  expect(renderedText(renderer)).toContain('••••1234')
  expect(renderedText(renderer)).toContain('当前凭据来源只读')
  expect(renderedText(renderer)).toContain('宿主环境变量')
  expect(renderer.root.findByProps({ 'aria-label': 'AI Studio API key' }).props.disabled).toBe(true)
})

it('shows host credential errors and environment file sources in the active desktop language', async () => {
  const settings = transport(document({ aistudioCredentialRef: '   ' }))
  const english = { active: 'en' }
  const { Card } = loadCard(1200, { getSnapshot: () => english, subscribe: () => () => {} })
  const status = vi.fn()
    .mockResolvedValueOnce({ status: 'error', configured: false, writable: false, message: 'AI Studio 凭据设置已变更' })
    .mockResolvedValueOnce({ status: 'ok', configured: true, writable: true, source: 'project-env' })
    .mockResolvedValueOnce({ status: 'ok', configured: true, writable: true, source: 'user-env' })
  const control = (method: string) => method === 'keyStatus' ? status() : Promise.resolve({ status: 'ok', models: [] })
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(React.createElement(Card, { remote: settings.remote, aistudioControl: control })) })
  renderers.push(renderer)
  expect(renderedText(renderer)).toContain('AI Studio credential settings changed')
  expect(renderedText(renderer)).not.toContain('凭据设置已变更')
  await act(async () => { await button(renderer, 'Check credentials again').props.onClick() })
  expect(renderedText(renderer)).toContain('Source: project environment file.')
  expect(renderer.root.findByProps({ 'aria-label': 'AI Studio API key' }).props.disabled).toBe(false)
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  await act(async () => { button(renderer, 'AI Studio').props.onClick() })
  expect(renderedText(renderer)).toContain('Source: user environment file.')
})

it('checks the saved Vertex credential source only on request and rejects stale verification and discovery', async () => {
  const path = 'C:/fixture/account.json'
  const initial = { vertexEnabled: true, vertexServiceAccountKey: path }
  const service = transport(document(initial))
  const oldReport = deferred<unknown>()
  const oldCatalog = deferred<unknown>()
  const selected = { mode: 'service-account', source: 'service-account', project: 'fixture-one', location: 'global', state: 'selected' }
  const next = { ...selected, mode: 'gcloud', source: 'gcloud', project: 'fixture-two' }
  const auth = vi.fn().mockResolvedValueOnce(selected).mockReturnValueOnce(oldReport.promise)
    .mockResolvedValueOnce(next).mockResolvedValueOnce({ ...next, state: 'verified' })
  const readModels = vi.fn(() => oldCatalog.promise)
  const { renderer } = await mount(service.remote, undefined, undefined, readModels, undefined, undefined, undefined, auth)
  expect(auth).not.toHaveBeenCalled()
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  expect(fieldInput(renderer, 'vertexAuthMode').props.value).toBe('service-account')
  expect(fieldInput(renderer, 'vertexServiceAccountKey').props.value).toBe(path)
  expect(renderedText(renderer)).toContain('fixture-one')
  expect(auth.mock.calls).toEqual([[{ verify: false }]])
  await act(async () => { button(renderer, '检查凭据').props.onClick(); button(renderer, '拉取模型').props.onClick() })
  await act(async () => { fieldInput(renderer, 'vertexAuthMode').props.onChange({ target: { value: 'gcloud' } }) })
  expect(button(renderer, '检查凭据').props.disabled).toBe(true)
  expect(button(renderer, '拉取模型').props.disabled).toBe(true)
  expect(renderer.root.findAllByProps({ name: 'vertexServiceAccountKey' })).toHaveLength(0)
  await act(async () => { oldReport.resolve({ ...selected, state: 'verified' }); oldCatalog.resolve({ status: 'ok', ids: ['gemini-4-stale'] }) })
  expect(renderedText(renderer)).not.toContain('fixture-one')
  expect(renderedText(renderer)).not.toContain('gemini-4-stale')
  service.set(document({ ...initial, vertexAuthMode: 'gcloud' }, 2))
  await act(async () => { await button(renderer, '保存').props.onClick() })
  expect(service.mutate.mock.calls[0]?.[1]).toEqual([{ op: 'set', path: ['vertexAuthMode'], value: 'gcloud' }])
  expect(renderedText(renderer)).toContain('fixture-two')
  await act(async () => { await button(renderer, '检查凭据').props.onClick() })
  expect(auth.mock.calls).toEqual([[{ verify: false }], [{ verify: true }], [{ verify: false }], [{ verify: true }]])
  expect(renderedText(renderer)).toContain('凭据检查通过')
  await act(async () => { fieldInput(renderer, 'vertexAuthMode').props.onChange({ target: { value: 'service-account' } }) })
  expect(fieldInput(renderer, 'vertexServiceAccountKey').props.value).toBe(path)
})

it('blocks both catalogs while a shared proxy edit is pending', async () => {
  const service = transport(document({ vertexProject: 'fixture', vertexAuthMode: 'environment' }))
  const read = vi.fn(async (method: string) => method === 'keyStatus'
    ? { status: 'ok', configured: true, writable: true } : { status: 'ok', models: [] })
  const { renderer } = await mount(service.remote, undefined, read, vi.fn())
  await act(async () => { fieldInput(renderer, 'proxyUrl').props.onChange({ target: { value: 'http://localhost:8888' } }) })
  expect(button(renderer, '刷新 AI Studio 模型目录').props.disabled).toBe(true)
  expect(renderedText(renderer)).toContain('请先保存连接设置')
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  expect(button(renderer, '拉取模型').props.disabled).toBe(true)
  expect(fieldInput(renderer, 'vertexAuthMode').props.value).toBe('environment')
  expect(renderer.root.findAllByProps({ name: 'vertexServiceAccountKey' })).toHaveLength(0)
})

it('supports keyboard navigation and limits the Vertex credential report to its documented fields', async () => {
  const service = transport(document({}))
  const auth = vi.fn(async ({ verify }: { verify: boolean }) => ({
    mode: 'auto', source: 'adc-file', project: 'fixture', location: 'global', state: verify ? 'verified' : 'selected',
    ...(verify ? { accessToken: 'synthetic-secret' } : {}),
  }))
  const { renderer } = await mount(service.remote, undefined, undefined, undefined, undefined, undefined, undefined, auth)
  const focus = vi.fn()
  const event = { key: 'ArrowRight', preventDefault: vi.fn(), currentTarget: { parentElement: { querySelectorAll: () => [{}, { focus }] } } }
  await act(async () => { button(renderer, 'AI Studio').props.onKeyDown(event) })
  expect(focus).toHaveBeenCalled()
  expect(event.preventDefault).toHaveBeenCalled()
  expect(button(renderer, 'Vertex AI').props['aria-selected']).toBe(true)
  expect(fieldInput(renderer, 'vertexAuthMode').props.value).toBe('auto')
  expect(renderedText(renderer)).toContain('本机默认 ADC 文件')
  await act(async () => { await button(renderer, '检查凭据').props.onClick() })
  expect(renderedText(renderer)).not.toContain('synthetic-secret')
  expect(renderedText(renderer)).not.toContain('凭据检查通过')
  expect(renderedText(renderer)).toContain('无法读取 Vertex AI 凭据状态')
})

it('keeps API and ACP drafts separate, gates enablement on consent, and reconciles external component changes', async () => {
  const host = transport(document())
  const before = { state: 'available', writable: true, revision: '1', enabled: false, singleUser: false, standaloneTool: true, executable: '' }
  const manager = { read: vi.fn().mockResolvedValue(before), save: vi.fn() }
  const { Card } = loadCard()
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(React.createElement(Card, { remote: host.remote, acpSettings: manager })) })
  renderers.push(renderer)
  const toggle = async (key: string, checked: boolean) => {
    await act(async () => { fieldInput(renderer, key).props.onChange({ target: { checked } }) })
  }
  const text = async (key: string, value: string) => {
    await act(async () => { fieldInput(renderer, key).props.onChange({ target: { value } }) })
  }
  const click = async (name: string) => { await act(async () => { await button(renderer, name).props.onClick() }) }
  expect(manager.read).not.toHaveBeenCalled()
  await text('proxyUrl', 'http://localhost:8080')
  const focus = vi.fn()
  const event = { key: 'End', preventDefault: vi.fn(), currentTarget: { parentElement: { querySelectorAll: () => [{}, {}, { focus }] } } }
  await act(async () => { button(renderer, 'AI Studio').props.onKeyDown(event) })
  expect(focus).toHaveBeenCalledOnce()
  expect(button(renderer, 'Antigravity ACP').props['aria-selected']).toBe(true)
  expect(manager.read).toHaveBeenCalledTimes(1)
  expect(manager.save).not.toHaveBeenCalled()
  expect(renderedText(renderer)).toContain('组件已关闭')
  await toggle('enabled', true)
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(true)
  await toggle('singleUser', true)
  await toggle('standaloneTool', false)
  await text('executable', 'relative/path')
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(true)
  await text('executable', '/local/agy')
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(false)
  manager.read.mockResolvedValueOnce({ state: 'unavailable' })
  await click('刷新组件状态')
  expect(fieldInput(renderer, 'executable').props.value).toBe('/local/agy')
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(true)
  await click('AI Studio')
  expect(fieldInput(renderer, 'proxyUrl').props.value).toBe('http://localhost:8080')
  const changed = { ...before, revision: '2', executable: '/external/agy' }
  manager.read.mockResolvedValueOnce(changed)
  await click('Antigravity ACP')
  expect(renderedText(renderer)).toContain('组件配置已在其他位置更改')
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(true)
  await click('保留 ACP 草稿')
  const wanted = { enabled: true, singleUser: true, standaloneTool: false, executable: '/local/agy' }
  manager.save.mockResolvedValueOnce({ ...changed, ...wanted, revision: '3' })
  await click('保存 ACP 设置')
  expect(manager.save).toHaveBeenCalledWith(changed, wanted, expect.any(Function))
  expect(renderedText(renderer)).toContain('已确认个人独占')
  expect(renderedText(renderer)).toContain('ACP 组件设置已保存')
  expect(host.mutate).not.toHaveBeenCalled()
  await toggle('enabled', false)
  expect(renderedText(renderer)).toContain('会中断正在执行的 Antigravity 子任务')
})

it('renders missing, read-only and guest ACP states and permits disabling a component with a legacy CLI path', async () => {
  const host = transport(document())
  const legacy = { state: 'available', revision: '1', writable: false, executable: 'legacy', singleUser: false, standaloneTool: true, enabled: true }
  const manager = { read: vi.fn().mockResolvedValueOnce({ state: 'missing' }).mockResolvedValueOnce({ ...legacy, outcome: 'readonly' })
    .mockResolvedValueOnce({ state: 'readonly' }).mockResolvedValueOnce({ ...legacy, writable: true }), save: vi.fn() }
  const { Card } = loadCard()
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(React.createElement(Card, { remote: host.remote, acpSettings: manager })) })
  renderers.push(renderer)
  const click = async (name: string) => { await act(async () => { await button(renderer, name).props.onClick() }) }
  await click('Antigravity ACP')
  expect(renderedText(renderer)).toContain('没有 Antigravity ACP 组件')
  await click('刷新组件状态')
  expect(fieldInput(renderer, 'executable').props.disabled).toBe(true)
  expect(renderedText(renderer).match(/此 Profile 的组件配置为只读/g)).toHaveLength(1)
  await click('刷新组件状态')
  expect(renderer.root.findAllByProps({ name: 'executable' })).toHaveLength(0)
  await click('刷新组件状态')
  await act(async () => { fieldInput(renderer, 'enabled').props.onChange({ target: { checked: false } }) })
  expect(button(renderer, '保存 ACP 设置').props.disabled).toBe(false)
  expect(manager.save).not.toHaveBeenCalled()
})



it('keeps the last Vertex quota after a failed refresh and labels sample region and time', async () => {
  const service = transport(document({ vertexEnabled: true, vertexProject: 'fixture-project', vertexLocation: 'global' }))
  const read = vi.fn()
    .mockResolvedValueOnce({ status: 'ok', fetchedAt: '2026-11-29T12:00:00Z',
      metrics: [], usage: [{ metric: 'aiplatform.googleapis.com/requests', location: 'asia-east1', endTime: '2026-11-29T11:57:00Z', dimensions: { base_model: 'gemini-4-hydrogen' }, value: 12 }] })
    .mockResolvedValueOnce({ status: 'error', message: 'fixture refresh failed' })
  const { renderer } = await mount(service.remote, undefined, undefined, undefined, undefined, read)
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  expect(read).not.toHaveBeenCalled()
  await act(async () => { button(renderer, '查看 Vertex AI 用量与配额').props.onClick() })
  const refresh = () => renderer.root.findByProps({ 'aria-label': '刷新 Vertex AI 用量与配额' })
  await act(async () => { refresh().props.onClick() })
  expect(refresh().props.disabled).toBe(false)
  const result = renderedText(renderer)
  for (const value of ['asia-east1', '2026-11-29 11:57:00 UTC', '配额上次成功读取', '刷新失败，仍显示上次成功的数据', 'fixture refresh failed']) expect(result).toContain(value)
})

it('keeps the last AI Studio model catalog if a manual refresh fails', async () => {
  const service = transport(document({ aistudioEnabled: true }))
  const control = async (method: string, args?: { force?: boolean }) => method !== 'models' ? { status: 'ok', configured: true, writable: true } : args?.force
    ? { status: 'error', message: 'fixture model refresh failed', models: [] }
    : { status: 'ok', models: [{ id: 'aistudio-gemini-4-neon', name: 'Gemini 4 Neon Long Upstream Label' }] }
  const { renderer } = await mount(service.remote, undefined, control)
  await act(async () => { renderer.root.findByProps({ 'aria-label': '刷新 AI Studio 模型目录' }).props.onClick() })
  const result = renderedText(renderer)
  expect(result).toContain('fixture model refresh failed')
  expect(result).toContain('4 Neon')
  expect(result).toContain('gemini-4-neon')
  expect(renderer.root.findByProps({ className: 'agy-model-id' }).children).toEqual(['gemini-4-neon'])
})

it('AUDIT: changing the saved Vertex project during a quota refresh must ignore the old result', async () => {
  const service = transport(document({ vertexEnabled: true, vertexProject: 'old-project', vertexLocation: 'global' }))
  const old = deferred<unknown>()
  const quota = (label: string) => ({ status: 'ok', fetchedAt: '2026-11-29T12:00:00.000Z',
    metrics: [{metric: label, displayName: label, unit: 'rpm', limits: [{value: 2}]}], usage: [] })
  const read = vi.fn(async (scope: { project: string }) => scope.project === 'old-project' ? old.promise : quota('NEW-PROJECT'))
  const { renderer } = await mount(service.remote, undefined, undefined, undefined, undefined, read)
  await act(async () => { button(renderer, 'Vertex AI').props.onClick() })
  await act(async () => { button(renderer, '查看 Vertex AI 用量与配额').props.onClick() })
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => { service.change(document({ vertexEnabled: true, vertexProject: 'new-project', vertexLocation: 'global' }, 2)) })
  expect(fieldInput(renderer, 'vertexProject').props.value).toBe('new-project')
  await act(async () => { old.resolve(quota('OLD-PROJECT')) })
  expect(renderedText(renderer)).not.toContain('OLD-PROJECT')
  expect(renderedText(renderer)).toContain('NEW-PROJECT')
})
