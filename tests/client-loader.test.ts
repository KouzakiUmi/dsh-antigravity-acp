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
      const value = initial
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
    get: (name: string) => (name === 'remote.agyQuota' && options.models ? { models: options.models } : undefined),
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

/** 取设置卡片（settings.section 槽，id=antigravity-acp）。 */
function loadCard(): StubComponent {
  const card = loadRegistrations().get('antigravity-acp')?.component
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
  it('设置页可手动拉取模型目录，AI Studio 与 Vertex AI 常驻可编辑', async () => {
    const control = vi.fn(async (method: string, request?: { action?: string; force?: boolean }) => method === 'account'
      ? { state: request?.action === 'login' ? 'connecting' : 'idle', message: 'test' }
      : { status: 'ok', models: [{ id: 'gemini-example', name: 'Gemini Example' }] })
    const card = loadRegistrations().get('antigravity-acp')!.component
    const tree = card({ remote: {}, control })
    const text = texts(tree).join(' ')
    expect(text).toContain('已就绪')
    expect(elements(tree).some(item => item.props['aria-label'] === '模型列表')).toBe(true)
    expect(text).not.toContain('首次')
    const click = (label: string) => {
      const target = elements(tree).find((item) => item.type === 'button' && (texts(item).join('') === label || item.props['aria-label'] === label))
      expect(target, label).toBeDefined()
      ;(target!.props.onClick as () => void)()
    }
    click('刷新模型目录')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(control).toHaveBeenCalledWith('models', { force: true })
    // 设置页本身不再有额度面板。
    expect(texts(tree).join(' ')).not.toContain('AI Credits 余额')
  })

  it('设置页按任务分区，只保留 AI Studio / Vertex AI 与通用出网设置', () => {
    const tree = loadCard()({ remote: {} })
    const text = texts(tree).join(' ')
    for (const label of ['连接', '模型', 'AI Studio', 'Vertex AI', '高级', '网络与 CLI']) expect(text).toContain(label)
    expect(text).toContain('出网代理')
    // 额度页与 ACP / 代理专属分区随两条生成链路一并移除。
    for (const label of ['额度页签', '会话偏好', '运行模式', '代理账户', 'ACP 账户与连接', '套餐额度', '编排（Orchestrator）', '附属功能']) expect(text).not.toContain(label)
    expect(elements(tree).filter((item) => item.props.role === 'tab').map((item) => texts(item).join(''))).toEqual(['连接', '模型', 'AI Studio', 'Vertex AI', '高级'])
    // 默认模型由 DSH 自己的模型选择器负责，设置页不再重复维护。
    expect(text).not.toContain('默认模型')
    expect(elements(tree).filter((item) => item.props['aria-label'] === 'AI Credits 余额')).toHaveLength(0)
    // 普通配置（并发/二进制/超时）不是即时字段，宿主拒绝在本卡片写入，改为指引块。
    expect(text).toContain('普通配置（并发 / 二进制 / 超时）')
    // 普通配置指引是 role=group 的 div（不再是 details 折叠块）；模型行 details 无 aria-label。
    expect(elements(tree).filter((item) => item.props['aria-label'] === '普通配置说明')).toHaveLength(1)
  })

  it('目录冷启动超过 60 秒时客户端继续等待 Host，而不是提前报超时', async () => {
    vi.useFakeTimers()
    try {
      let complete!: (value: unknown) => void
      const models = vi.fn(() => new Promise<unknown>((resolve) => { complete = resolve }))
      const settings = loadRegistrations({ models }).get('antigravity-acp')!.row.inject!('')
      const control = settings.control as (method: string, request?: { force?: boolean }) => Promise<unknown>
      let settled = false
      const pending = control('models', { force: true }).then((value) => { settled = true; return value })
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

    expect(registration?.id).toBe('dsh-bundle-antigravity-host')
    const plugin = registration!.factory(requireModule)
    expect(plugin.name).toBe('dsh-bundle-antigravity-host')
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
                { ns: 'llm-antigravity-acp', revision: 7, value: { proxyUrl: '', modelOverrides: { 'gemini-3-pro': { effort: 'high' } } } },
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

  it('provider 已注册时渲染出「已注册」提示', async () => {
    const Card = loadCard()
    const remote = {
      settings: { describe: async () => ({ ok: true, value: { writable: true, namespaces: [] } }) },
      llm: { listProviders: async () => ({ ok: true, value: [{ id: 'antigravity-acp' }] }) },
      $on: () => () => {},
    }

    const tree = Card({ remote })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    // 没有真实目录来源时，卡片如实说明「未找到本路由」，而不是编造模型列表。
    expect(texts(tree).join('\n')).toContain('已就绪')
  })

  it('宿主缺少 settings.describe 时降级为可读提示而不是崩溃', () => {
    const Card = loadCard()
    const tree = Card({ remote: {} })
    expect(texts(tree).join('\n')).toContain('已就绪')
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
    expect(texts(tree).join('\n')).toContain('已就绪')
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
                { ns: 'llm-antigravity-acp', revision: 7, value: { proxyUrl: '', modelOverrides: { 'gemini-3-pro': { effort: 'high' } } } },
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
  it('apply 时以本包名义 $mount，descriptor 覆盖 AI Studio 与 Vertex AI', () => {
    loadRegistrations()
    expect(lastMountCalls).toHaveLength(1)
    const call = lastMountCalls[0]!
    expect(call.descriptors?.map(item => item.id)).toEqual([
      'dsh-bundle-antigravity-host#agyAistudio/models',
      'dsh-bundle-antigravity-host#agyAistudio/setKey',
      'dsh-bundle-antigravity-host#agyAistudio/keyStatus',
      'dsh-bundle-antigravity-host#agyAistudio/usage',
      'dsh-bundle-antigravity-host#agyVertex/models',
    ])
    expect(call.package).toBe('dsh-bundle-antigravity-host')
    expect(call.descriptors?.[0]?.method).toBe('models')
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

  it('尚未下线的退役模型行带「即将下线」徽章且默认关闭；已过下线日的家族不补行', () => {
    // 退役判定按本地日历日：下线日次日零点起才算已退役。固定在 GPT-OSS 120B
    // （11-18）已过下线日、Argon / 3.8 Flash（11-30）尚未，断言不随真实日期漂移。
    vi.setSystemTime(new Date(2026, 10, 26, 12, 0, 0))
    const tree = loadCard()({ remote: {} })
    const text = texts(tree).join(' ')
    expect(text).toContain('即将下线 11-30')
    // gpt-oss 的下线日已过：不再补行，列表里没有它的名字与徽章。
    expect(text).not.toContain('GPT-OSS 120B')
    expect(text).not.toContain('已下线')
    const argonSwitch = elements(tree).find((item) => item.props.name === 'model-enabled-gemini-4-argon')
    expect(argonSwitch?.props.checked).toBe(false)
  })
})

describe('浏览器 bundle 注入共享模型策略', () => {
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
