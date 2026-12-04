import { buildClientSource } from '../scripts/client-bundle.mjs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** 组件返回的元素树节点（createElement 桩的产物）；条件渲染时可能返回 null。 */
interface StubElement {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

type StubComponent = (props: Record<string, unknown>) => StubElement | null

interface SlotRegistration {
  row: {
    id: string
    name?: string
    order?: number
    inject?: (sessionId: string) => Record<string, unknown>
  }
  component: StubComponent
}

/** 在带最小 React 桩的上下文里加载 client.js，取出它注册的全部槽条目。 */
/** 最近一次 `loadRegistrations` 期间，组件写 state 时传入的值（按顺序）。 */
let lastStateCalls: unknown[] = []
const effectCleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of effectCleanups.splice(0)) cleanup() })
afterEach(() => { vi.useRealTimers() })

let latestStateValues: unknown[] = []

/** 最近一次 `loadRegistrations` 期间，`ctx.remote.$mount(...)` 收到的 remote 声明。 */
let lastMountCalls: Array<{ package?: string; descriptors?: Array<{ id?: string; method?: string }> }> = []

/** 注入的 remote 替身选项：目前只有设置页的目录读取需要。 */
interface LoaderOptions {
  models?: (request?: { force?: boolean }) => Promise<unknown>
  acp?: Record<string, (...args: any[]) => Promise<unknown>>
}

function loadRegistrations(options: LoaderOptions = {}): Map<string, SlotRegistration> {
  lastStateCalls = []
  latestStateValues = []
  lastMountCalls = []
  let registration: {
    factory: (require: (id: string) => unknown) => { apply: (ctx: Record<string, unknown>) => void }
  } | undefined
  runInNewContext(buildClientSource(), {
    window: { __ModuleLoader__: { load: (value: unknown) => { registration = value as typeof registration } }, innerHeight: 844 },
    // vm 上下文没有浏览器/Node 宿主 API；设置页的等待循环需要显式注入定时器。
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    // 沿用测试进程的 Date：vi.setSystemTime 才能固定 client 的退役判定（vm 上下文默认有自己的内建 Date）。
    Date,
    document: { documentElement: { clientWidth: 375 } },
  })
  if (!registration) throw new Error('client.js 未向 __ModuleLoader__ 注册')

  let stateIndex = 0
  let refIndex = 0
  const react = {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): StubElement {
      if (typeof type === 'function') {
        const rendered = (type as StubComponent)({ ...(props ?? {}), children: children.flat() })
        return rendered ?? { type: 'fragment', props: {}, children: [] }
      }
      return { type, props: props ?? {}, children: children.flat() }
    },
    // 记录 setState 的入参，供需要观察状态迁移的用例断言。
    useState: (initial: unknown) => {
      const index = stateIndex++
      const value = typeof initial === 'function' ? initial() : initial
      latestStateValues[index] = value
      return [value, (next: unknown) => {
        const resolved = typeof next === 'function' ? (next as (previous: unknown) => unknown)(latestStateValues[index]) : next
        latestStateValues[index] = resolved
        lastStateCalls.push(resolved)
      }]
    },
    useCallback: <T,>(fn: T) => fn,
    // 维持挂载直到 afterEach，让卸载清理逻辑在 afterEach 里统一执行。
    useEffect: (fn: () => void | (() => void)) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
    },
    // 测试环境无真实绘制阶段，layout effect 与普通 effect 同口径执行。
    useLayoutEffect: (fn: () => void | (() => void)) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
    },
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
    useId: () => 'test',
    useMemo: <T,>(fn: () => T) => fn(),
    useRef: <T,>(initial: T) => {
      refIndex++
      let value: unknown = initial
      return { get current() { return value }, set current(next: unknown) { value = next } }
    },
  }

  const registrations = new Map<string, SlotRegistration>()
  const mountedPackages = new Set<string>()
  const slots = {
    inject: (_name: string, factory: () => unknown) => {
      factory()
      return () => {}
    },
    register: (row: SlotRegistration['row'], target: StubComponent) => {
      registrations.set(row.id, { row, component: (props) => { stateIndex = 0; refIndex = 0; return target(props) } })
      return () => {}
    },
  }
  const scope = {
    slots,
    effect: (fn: () => () => void) => {
      fn()
      return () => {}
    },
    inject: (_deps: unknown, fn: (child: unknown) => void) => {
      fn(scope)
      return () => {}
    },
    get: (name: string) => name === 'remote.agyAntigravity' ? options.acp
      : name === 'remote.agyAistudio' && options.models ? { models: options.models } : undefined,
    // 忠实模拟 cordis 的 ReflectService：读取**未 inject** 的 `remote.<ns>` 属性会抛
    // 「cannot get property "remote.<ns>" without inject」。贡献型 remote 不进 inject，
    // 因此组件只能走 `ctx.get('remote.<ns>')`；这条替身行为让写错的一行在测试里就暴露。
    remote: new Proxy(
      {
        $mount: (declaration: unknown) => {
            const descriptor = declaration as (typeof lastMountCalls)[number]
            if (!descriptor.package || mountedPackages.has(descriptor.package)) throw new Error('typert: Remote package is already registered')
            mountedPackages.add(descriptor.package)
            lastMountCalls.push(descriptor)
          return Promise.resolve(() => {})
        },
      },
      {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && prop in target) return Reflect.get(target, prop, receiver)
          throw new Error(`cannot get property "remote.${String(prop)}" without inject`)
        },
      },
    ),
  }
  const plugin = registration.factory(() => react)
  plugin.apply(scope)
  return registrations
}

/** 取设置卡片（settings.section 槽，id=google-one）。 */
function loadCard(): StubComponent {
  const card = loadRegistrations().get('google-one')?.component
  if (!card) throw new Error('client.js 未注册 settings.section 卡片')
  return card
}

/** 收集卡片里所有文本节点，用于断言渲染出的说明文案。 */
function texts(node: unknown, into: string[] = []): string[] {
  if (typeof node === 'string') into.push(node)
  else if (node && typeof node === 'object') {
    for (const child of (node as StubElement).children ?? []) texts(child, into)
  }
  return into
}

function elements(node: unknown): StubElement[] {
  if (!node || typeof node !== 'object') return []
  const value = node as StubElement
  return [value, ...(value.children ?? []).flatMap(elements)]
}
describe('browser client module', () => {
  it('设置页可手动拉取 AI Studio 模型目录，不再有全局模型列表', async () => {
    const aistudioControl = vi.fn(async () => ({ status: 'ok', models: [{ id: 'aistudio-gemini-example', name: 'Gemini Example' }] }))
    const card = loadRegistrations().get('google-one')!.component
    const tree = card({ remote: {}, aistudioControl })
    const text = texts(tree).join(' ')
    expect(text).toContain('路由状态未知')
    expect(text).toContain('AI Studio')
    expect(elements(tree).some(item => item.props['aria-label'] === '模型列表')).toBe(false)
    expect(text).not.toContain('首次')
    const click = (label: string) => {
      const target = elements(tree).find((item) => item.type === 'button' && (texts(item).join('') === label || item.props['aria-label'] === label))
      expect(target, label).toBeDefined()
      ;(target!.props.onClick as () => void)()
    }
    click('刷新 AI Studio 模型目录')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(aistudioControl).toHaveBeenCalledWith('models', { force: true })
    // 设置页本身不再有额度面板。
    expect(texts(tree).join(' ')).not.toContain('AI Credits 余额')
  })

  it('shows both model providers and an independent ACP delegation tab', () => {
    const tree = loadCard()({ remote: {} })
    const text = texts(tree).join(' ')
    for (const label of ['AI Studio', 'Vertex AI', '共享网络设置']) expect(text).toContain(label)
    expect(text).toContain('出网代理')
    // Legacy model routing, account login and subscription panels stay retired.
    for (const label of ['额度页签', '会话偏好', '运行模式', '代理账户', 'ACP 账户与连接', '套餐额度', '编排（Orchestrator）', '附属功能']) expect(text).not.toContain(label)
    expect(elements(tree).filter((item) => item.props.role === 'tab').map((item) => texts(item).join(''))).toEqual(['AI Studio', 'Vertex AI', 'Antigravity ACP'])
    // 默认模型由 DSH 自己的模型选择器负责，设置页不再重复维护。
    expect(text).not.toContain('默认模型')
    expect(elements(tree).filter((item) => item.props['aria-label'] === 'AI Credits 余额')).toHaveLength(0)
  })

  it('目录冷启动超过 60 秒时客户端继续等待 Host，而不是提前报超时', async () => {
    vi.useFakeTimers()
    try {
      let complete!: (value: unknown) => void
      const models = vi.fn(() => new Promise<unknown>((resolve) => { complete = resolve }))
      const settings = loadRegistrations({ models }).get('google-one')!.row.inject!('')
      const aistudioControl = settings.aistudioControl as (method: string, request?: { force?: boolean }) => Promise<unknown>
      let settled = false
      const pending = aistudioControl('models', { force: true }).then((value) => { settled = true; return value })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(settled).toBe(false)
      expect(models).toHaveBeenCalledWith({ force: true })
      const snapshot = { status: 'ok', models: [{ id: 'example', name: 'Example' }] }
      complete(snapshot)
      expect(await pending).toEqual(snapshot)
    } finally { vi.useRealTimers() }
  })

  it('代理说明明确留空继承宿主环境，不承诺强制直连', () => {
    const tree = loadCard()({ remote: {} })
    expect(texts(tree).join('')).toContain('留空继承宿主代理环境')
  })

  it('returns its plugin exports when the DSH loader supplies only require', () => {
    let registration: {
      id: string
      factory: (require: (id: string) => unknown) => {
        name: string
        inject: string[]
        apply: (ctx: unknown) => void
      }
    } | undefined
    const requireModule = (id: string) => {
      expect(id).toBe('react')
      return { createElement() {} }
    }

    runInNewContext(buildClientSource(), {
      window: {
        __ModuleLoader__: {
          load(value: NonNullable<typeof registration>) {
            registration = value
          },
        },
      },
    })

    expect(registration?.id).toBe('dsh-google-one')
    const plugin = registration!.factory(requireModule)
    expect(plugin.name).toBe('dsh-google-one')
    // remote.settings / remote.llm 必须逐个声明：缺任一项时读属性会抛
    // 「cannot get property "remote.<ns>" without inject」并击穿 settings.section。
    expect(plugin.inject).toEqual(['locale', 'slots', 'remote', 'remote.settings', 'remote.llm'])
    expect(plugin.apply).toBeTypeOf('function')
  })

  it('设置页只经 settings.describe/listProviders 取数，绝不调用宿主不存在的 llm.listModels', async () => {
    const Card = loadCard()
    const calls = { describe: 0, listProviders: 0, listModels: 0, on: [] as string[] }
    const remote = {
      settings: {
        describe: async () => {
          calls.describe += 1
          return {
            ok: true,
            value: {
              writable: true,
              namespaces: [
                { ns: 'google-one', revision: 7, value: { proxyUrl: '', modelOverrides: { 'gemini-3-pro': { effort: 'high' } } } },
              ],
            },
          }
        },
      },
      llm: {
        listProviders: async () => {
          calls.listProviders += 1
          return { ok: true, value: [{ id: 'antigravity-acp', name: 'Antigravity (ACP)' }] }
        },
        // 真实宿主没有这个方法；一旦卡片回退到它，这里会被调用并让断言失败。
        listModels: async () => {
          calls.listModels += 1
          return []
        },
      },
      $on: (name: string) => {
        calls.on.push(name)
        return () => {}
      },
    }

    Card({ remote })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(calls.describe).toBeGreaterThanOrEqual(1)
    expect(calls.listProviders).toBeGreaterThanOrEqual(1)
    expect(calls.listModels).toBe(0)
    // 配置变更后应自动刷新卡片。
    expect(calls.on).toContain('settings/document-updated')
  })

  it('provider 探测完成前不冒报已就绪，查询后保存实际路由', async () => {
    const Card = loadCard()
    const remote = {
      settings: { describe: async () => ({ ok: true, value: { writable: true, namespaces: [] } }) },
      llm: { listProviders: async () => ({ ok: true, value: [{ id: 'aistudio' }] }) },
      $on: () => () => {},
    }
    const tree = Card({ remote })
    expect(texts(tree).join('\n')).toContain('路由状态未知')
    await vi.waitFor(() => expect(lastStateCalls).toContainEqual(['aistudio']))
  })

  it('宿主缺少 settings.describe 时降级为可读提示而不是崩溃', () => {
    const Card = loadCard()
    const tree = Card({ remote: {} })
    expect(texts(tree).join('\n')).toContain('路由状态未知')
  })

  it('remote.<ns> 属性访问抛「without inject」时降级，绝不把异常抛出组件', () => {
    const Card = loadCard()
    // 复现宿主 ReflectService 的行为：缺 inject 时连读属性都会抛。
    const denied = (ns: string) => {
      throw new Error(`cannot get property "${ns}" without inject`)
    }
    const remote = {
      get settings() {
        return denied('remote.settings')
      },
      get llm() {
        return denied('remote.llm')
      },
      $on: () => () => {},
    }

    // 异常若穿出组件，React 侧会击穿 settings.section 卡片并弄坏设置页。
    expect(() => Card({ remote })).not.toThrow()
    const tree = Card({ remote })
    expect(texts(tree).join('\n')).toContain('路由状态未知')
  })

  it('设置页只经 settings.describe/listProviders 取数，绝不调用宿主不存在的 llm.listModels', async () => {
    const Card = loadCard()
    const calls = { describe: 0, listProviders: 0, listModels: 0, on: [] as string[] }
    const remote = {
      settings: {
        describe: async () => {
          calls.describe += 1
          return {
            ok: true,
            value: {
              writable: true,
              namespaces: [
                { ns: 'google-one', revision: 7, value: { proxyUrl: '', modelOverrides: { 'gemini-3-pro': { effort: 'high' } } } },
              ],
            },
          }
        },
      },
      llm: {
        listProviders: async () => {
          calls.listProviders += 1
          return { ok: true, value: [{ id: 'antigravity-acp', name: 'Antigravity (ACP)' }] }
        },
        // 真实宿主没有这个方法；一旦卡片回退到它，这里会被调用并让断言失败。
        listModels: async () => {
          calls.listModels += 1
          return []
        },
      },
      $on: (name: string) => {
        calls.on.push(name)
        return () => {}
      },
    }

    Card({ remote })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(calls.describe).toBeGreaterThanOrEqual(1)
    expect(calls.listProviders).toBeGreaterThanOrEqual(1)
    expect(calls.listModels).toBe(0)
    // 配置变更后应自动刷新卡片。
    expect(calls.on).toContain('settings/document-updated')
  })
})

/**
 * 贡献型 remote 的客户端挂载（2026-10-17 回归）。
 *
 * 实测契约（对照同宿主上正常工作的 dsh-subusage）：贡献型 remote 必须在客户端显式
 * `ctx.remote.$mount({ package, descriptors })`，之后 `ctx.get("remote.<ns>")` 才查得到。
 * 只做 Host 侧注册而漏挂载 → 客户端永远等不到服务。这里把挂载声明钉住。
 */
describe('贡献型 remote 的客户端挂载', () => {
  it('mounts both Google API providers and the Antigravity component manager once', () => {
    loadRegistrations()
    expect(lastMountCalls).toHaveLength(1)
    const call = lastMountCalls[0]!
    expect(call.descriptors?.map(item => item.id)).toEqual([
      'dsh-google-one#agyAistudio/models',
      'dsh-google-one#agyAistudio/setKey',
      'dsh-google-one#agyAistudio/keyStatus',
      'dsh-google-one#agyAistudio/usage',
      'dsh-google-one#agyVertex/models',
      'dsh-google-one#agyVertex/authStatus',
      'dsh-google-one#agyVertex/usage',
      'dsh-google-one#agyVertex/quotas',
      'dsh-google-one#agyVertex/pricing',
      'dsh-google-one#agyAntigravity/read',
      'dsh-google-one#agyAntigravity/save',
      'dsh-google-one#agyAntigravity/setEnabled',
    ])
    expect(call.package).toBe('dsh-google-one')
    expect(call.descriptors?.[0]?.method).toBe('models')
  })

  it('saves confirmed config before enabling and stops when the host reports a conflict or pending restart', async () => {
    const config = { executable: '', singleUser: false, standaloneTool: true }
    const base = { status: 'ok', writable: true, config, revision: '1'.repeat(64), enabled: false }
    const afterConfig = { ...base, revision: '2'.repeat(64), config: { ...config, singleUser: true } }
    const acp = {
      read: vi.fn(async () => base), save: vi.fn().mockResolvedValue(afterConfig),
      setEnabled: vi.fn().mockResolvedValue({ ...afterConfig, revision: '3'.repeat(64), enabled: true }),
    }
    const registered = loadRegistrations({ acp }).get('google-one')!
    const manager = registered.row.inject!('').acpSettings as {
      read(): Promise<Record<string, unknown>>
      save(base: Record<string, unknown>, draft: Record<string, unknown>, active?: () => boolean): Promise<Record<string, unknown>>
    }
    expect(acp.read).not.toHaveBeenCalled()
    const snapshot = await manager.read()
    const draft = { ...afterConfig.config, enabled: true }
    expect(await manager.save(snapshot, draft)).toMatchObject({ revision: '3'.repeat(64), enabled: true, singleUser: true })
    expect(acp.save).toHaveBeenCalledWith({ revision: base.revision, config: afterConfig.config })
    expect(acp.setEnabled).toHaveBeenCalledWith({ revision: afterConfig.revision, enabled: true })
    for (const code of ['conflict', 'restart-required']) {
      acp.save.mockResolvedValueOnce({ ...afterConfig, status: code })
      await expect(manager.save(snapshot, draft)).rejects.toMatchObject({ code })
      expect(acp.setEnabled).toHaveBeenCalledTimes(1)
    }
    await expect(manager.save(snapshot, draft, () => false)).rejects.toThrow()
    expect(acp.save).toHaveBeenCalledTimes(3)
    const legacy = { ...snapshot, enabled: true, executable: 'legacy-path' }
    acp.setEnabled.mockResolvedValueOnce({ ...base, revision: '4'.repeat(64), config: { ...config, executable: 'legacy-path' } })
    expect(await manager.save(legacy, { ...legacy, enabled: false })).toMatchObject({ enabled: false, executable: 'legacy-path' })
    expect(acp.save).toHaveBeenCalledTimes(3)
  })
})

describe('退役模型表：client 内置表与 host 单一规则源一致', () => {
  it('client bundle 内的退役家族与日期和 host MODEL_RETIREMENTS 完全相同', async () => {
    const { MODEL_RETIREMENTS: hostTable } = await import('../src/adapter/model-retirement.js')
    const source = buildClientSource()
    // 正则依赖 client.js 中字面量的 4 空格缩进；改表结构时同步本断言（client 无法直接导出常量）。
    const match = source.match(/const MODEL_RETIREMENTS = (\[[\s\S]*?\n    \])/)
    expect(match).not.toBeNull()
    // 截取的是纯对象字面量，隔离求值，不接触组件作用域。
    const clientTable = (new Function(`return ${match![1]}`)()) as Array<{
      familyId: string
      name: string
      retireAt: string
      migration?: string
    }>
    // 规则源核心字段（家族与下线日期）必须逐字一致；migration 两侧用途不同：
    // host 是可路由家族 ID，client 是徽章显示名。
    expect(clientTable.map(({ familyId, retireAt }) => ({ familyId, retireAt })))
      .toEqual(hostTable.map(({ familyId, retireAt }) => ({ familyId, retireAt })))
    expect(clientTable.every((entry) => entry.name.length > 0)).toBe(true)
    // 迁移目标是可路由的活跃家族 ID（不在退役表内），gpt-oss 无替代。
    expect(hostTable.find((entry) => entry.familyId === 'gemini-4-argon')?.migrationFamily).toBe('gemini-4-hydrogen')
    expect(hostTable.find((entry) => entry.familyId === 'gemini-3.8-flash')?.migrationFamily).toBe('gemini-4-hydrogen')
    expect(hostTable.find((entry) => entry.familyId === 'gpt-oss-120b')?.migrationFamily).toBeUndefined()
  })

  it('AI Studio 与 Vertex 年代默认结果与 Host 同源', async () => {
    const { defaultChatModelEnabled: hostFn } = await import('../src/adapter/model-catalog-policy.js')
    const source = buildClientSource()
    const shared = source.slice(source.indexOf('function bareModelId('), source.indexOf('/** 已退役家族不自动启用'))
    expect(shared).toContain('function defaultChatModelEnabled')
    const clientFn = new Function('id', `${shared}\nreturn defaultChatModelEnabled(id)`) as (id: string) => boolean
    const ids = [
      'aistudio-gemini-4-argon', 'aistudio-gemini-4.5-flash', 'gemini-4-hydrogen',
      'aistudio-gemini-3.8-flash', 'aistudio-gemini-3-pro', 'aistudio-gemini-2.5-flash',
      'aistudio-gemini-2.0-flash', 'aistudio-gemini-1.5-pro', 'aistudio-gemini-1.0-pro',
      'aistudio-gemma-3-27b-it', 'aistudio-learnlm-2.0-flash-experimental', '',
    ]
    for (const id of ids) expect(clientFn(id), id).toBe(hostFn(id))
  })
})
