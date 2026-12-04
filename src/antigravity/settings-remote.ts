import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, type InvocationDescriptor, type TypertCodec } from '@deepseek-ai/dsh-typert-protocol'

const SERVICE = 'agyAntigravity'
const ROW = 'google-one-antigravity'
const MODULE = 'dsh-google-one/antigravity'

type Config = { executable: string; singleUser: boolean; standaloneTool: boolean }
const statuses = ['ok', 'missing', 'unavailable', 'readonly', 'conflict', 'invalid', 'error', 'restart-required', 'overridden'] as const
type Status = typeof statuses[number]
type Result = { status: Status; writable: boolean; enabled?: boolean; revision?: string; config?: Config }
type Save = { revision: string; config: Config }
type Toggle = { revision: string; enabled: boolean }

// Optional Desktop services. A headless composition can omit all three.
interface Entry { id: string; disabled: boolean; options: { id: string; name: string; config?: unknown } }
interface Editor {
  entries(): Entry[]
  editRow(entry: Entry, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}
interface Manager {
  listPlugins(): Promise<{ entryId: string; moduleName: string; patchId?: string; readOnlyReason?: string; enabled: boolean }[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<{ application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled' }>
}
interface Snapshot { view: Result; entry?: Entry; editor?: Editor; manager?: Manager }

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const revision = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const configKeys = ['executable', 'singleUser', 'standaloneTool'] as const

function readConfig(raw: unknown): Config | undefined {
  if (!record(raw)) return undefined
  const { executable = '', singleUser = false, standaloneTool = true } = raw
  return typeof executable === 'string' && typeof singleUser === 'boolean' && typeof standaloneTool === 'boolean'
    ? { executable, singleUser, standaloneTool } : undefined
}

function saveRequest(input: unknown): Save {
  if (!record(input) || !revision(input.revision) || Object.keys(input).length !== 2) throw new Error('Invalid ACP configuration request')
  const raw = input.config
  if (!record(raw) || Object.keys(raw).length !== 3 || !configKeys.every(key => Object.hasOwn(raw, key))) throw new Error('Invalid ACP configuration')
  const config = readConfig(raw)
  if (!config || config.executable.length > 4096 || /[\u0000-\u001f\u007f]/u.test(config.executable)
    || (config.executable !== '' && !isAbsolute(config.executable))) throw new Error('Use an absolute executable path or leave it empty')
  return { revision: input.revision, config }
}

function toggleRequest(input: unknown): Toggle {
  if (!record(input) || !revision(input.revision) || Object.keys(input).length !== 2 || typeof input.enabled !== 'boolean') throw new Error('Invalid ACP switch request')
  return { revision: input.revision, enabled: input.enabled }
}

function parseResult(raw: unknown): Result {
  if (!record(raw) || !statuses.some(status => status === raw.status) || typeof raw.writable !== 'boolean'
    || (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') || (raw.revision !== undefined && !revision(raw.revision))) throw new Error('Invalid ACP component status')
  const config = raw.config === undefined ? undefined : readConfig(raw.config)
  if (raw.config !== undefined && !config) throw new Error('Invalid ACP component configuration')
  return { status: raw.status as Status, writable: raw.writable, ...(typeof raw.enabled === 'boolean' && { enabled: raw.enabled }),
    ...(typeof raw.revision === 'string' && { revision: raw.revision }), ...(config && { config }) }
}

function codec(name: string, parse: (raw: unknown) => unknown): TypertCodec {
  return { mode: 'strict', typeSymbol: 'dsh-google-one#' + name, create: () => ({ parse }) }
}
const requests = { read: undefined, save: codec('AntigravitySaveRequest', saveRequest), setEnabled: codec('AntigravityEnableRequest', toggleRequest) }
export const ANTIGRAVITY_SETTINGS_INVOCATIONS: readonly InvocationDescriptor[] = Object.entries(requests).map(([method, request]) => ({
  id: 'dsh-google-one#' + SERVICE + '/' + method, service: SERVICE, namespace: SERVICE, method, invocation: { kind: 'direct' },
  parameters: request ? [{ name: 'request', source: 'json', wire: 'request', codec: request }] : [],
  result: codec('AntigravityComponentResult', parseResult),
}))

function stamp(id: string, raw: unknown, enabled: boolean, switchRevision: number) {
  return createHash('sha256').update(JSON.stringify([id, raw, enabled, switchRevision])).digest('hex')
}

/** The base bundle owns this settings surface even when the delegation row is off. */
export class AntigravitySettingsRemote extends TypertRemoteService {
  private tail: Promise<unknown> = Promise.resolve()
  private switchRevision = 0

  constructor(private readonly host: Context) { super(host, SERVICE) }

  private async snapshot(): Promise<Snapshot> {
    const editor = this.host.get('configEditor') as Editor | undefined
    const manager = this.host.get('pluginManager') as Manager | undefined
    const settings = this.host.get('settings') as { writable: boolean } | undefined
    if (!editor || !manager || !settings) return { view: { status: 'unavailable', writable: false } }
    const entries = editor.entries().filter(item => item.options.id === ROW && item.options.name === MODULE)
    const entry = entries[0]
    if (!entry || entries.length !== 1) return { view: { status: 'missing', writable: false } }
    const rows = (await manager.listPlugins()).filter(item => item.entryId === entry.id && item.moduleName === MODULE)
    const row = rows[0]
    if (!row || rows.length !== 1) return { view: { status: 'missing', writable: false } }
    const raw = entry.options.config ?? {}
    const config = readConfig(raw)
    const writable = settings.writable === true && row.patchId === ROW && row.readOnlyReason === undefined && config !== undefined
    return { editor, manager, entry, view: { status: writable ? 'ok' : 'readonly', writable, enabled: row.enabled,
      revision: stamp(entry.id, raw, row.enabled, this.switchRevision), ...(config && { config }) } }
  }

  // Cordis binds this.ctx to the call context. The captured host has no peer identity.
  async read(): Promise<Result> {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') return { status: 'readonly', writable: false }
    try { return (await this.snapshot()).view } catch { return { status: 'error', writable: false } }
  }

  save(input: unknown): Promise<Result> {
    return this.change(() => saveRequest(input))
  }

  setEnabled(input: unknown): Promise<Result> {
    return this.change(() => toggleRequest(input))
  }

  private change(parse: () => Save | Toggle): Promise<Result> {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') return Promise.resolve({ status: 'readonly', writable: false })
    let request: Save | Toggle
    try { request = parse() } catch { return Promise.resolve({ status: 'invalid', writable: false }) }
    const run = this.tail.then(async (): Promise<Result> => {
      const { editor, manager, entry, view } = await this.snapshot()
      if (!view.writable || !editor || !manager || !entry || !view.config) return view
      if (request.revision !== view.revision) return { ...view, status: 'conflict' }
      let status: Status = 'ok'
      let raced = false
      const prior = view.config
      try {
        if ('config' in request) {
          const next = request.config
          if (!isDeepStrictEqual(next, prior)) {
            await editor.editRow(entry, current => {
              // The official editor synchronizes external profile edits before calling us inside its lock.
              if (stamp(entry.id, current, !entry.disabled, this.switchRevision) !== request.revision) {
                raced = true
                throw new Error('ACP component changed')
              }
              const updated = { ...current }
              for (const key of configKeys) if (prior[key] !== next[key]) updated[key] = next[key]
              return updated
            })
          }
        } else {
          // A restart-deferred patch can differ from the running switch. Honor an explicit change in either direction.
          if (request.enabled && !prior.singleUser) return { ...view, status: 'invalid' }
          // A persisted switch can leave the live inventory unchanged until restart.
          // Invalidate older page revisions even if the official manager reports a partial failure.
          this.switchRevision++
          const { application } = await manager.setPluginEnabled(entry.id, request.enabled)
          if (application !== 'applied') status = application === 'restart-required' || application === 'overridden' ? application : 'error'
        }
      } catch { status = raced ? 'conflict' : 'error' }
      // A profile write may persist even when hot reload was refused or deferred.
      const latest = (await this.snapshot()).view
      if (latest.status !== 'ok') return latest
      if (status === 'ok' && 'enabled' in request && latest.enabled !== request.enabled) status = 'overridden'
      return { ...latest, status }
    }).catch((): Result => ({ status: 'error', writable: false }))
    this.tail = run
    return run
  }
}
