import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ColabToolContext } from './index.js'
import { ColabRunError, type CliResult } from './runner.js'

const HARDWARE = ['CPU', 'T4', 'L4', 'G4', 'A100', 'H100', 'V5E1', 'V6E1'] as const
const ACTIONS = ['create', 'stop', 'restart-kernel'] as const
type Hardware = typeof HARDWARE[number]
type Action = typeof ACTIONS[number]
type Schema = ToolDefinition['output']['schema']
type RuntimeState = 'idle' | 'busy'

interface Assignment {
  name: string | null
  endpoint: string
  hardware: Hardware
  shape: string
  variant: string
  state: RuntimeState | null
}

export function validSessionName(name: string): boolean {
  return name.length > 0 && name.length <= 64 && /^[A-Za-z0-9]/.test(name) && !/[^A-Za-z0-9_-]/.test(name)
}

// Names belong to the CLI's local state. Orphaned assignments and names that cannot be
// targeted through this component are counted separately. Endpoint identities stay internal.
function readRow(line: string): Assignment | undefined {
  const row = /^\[([^\]\r\n]+)\] ([A-Za-z0-9._-]+) \| Hardware: ([A-Z0-9]+) \| Shape: (Standard|High-RAM) \| Variant: (DEFAULT|GPU|TPU)(?: \| Status: (IDLE|BUSY \([^\r\n]*\)))?$/.exec(line)
  if (!row) return
  const [, name, endpoint, hardware, shape, variant, status] = row
  const supportedHardware = HARDWARE.find(value => value === hardware)
  if (!name || !endpoint || !shape || !variant || !supportedHardware) return
  return { name: validSessionName(name) ? name : null, endpoint, hardware: supportedHardware, shape, variant,
    state: !status ? null : status === 'IDLE' ? 'idle' : 'busy' }
}

function observedLines(result: CliResult): string[] {
  if (result.truncated) throw new Error('The Colab CLI session report was incomplete.')
  return result.stdout.split(/\r?\n/).filter(line => line.length > 0 && !/^\[colab\] Pruned \d+ stale local session\(s\)\.$/.test(line))
}

function readAssignments(result: CliResult): Assignment[] {
  const lines = observedLines(result)
  if (lines.length === 1 && lines[0] === '[colab] No active sessions found on server.') return []
  if (!lines.length) throw new Error('Colab CLI did not report the active assignments.')
  const assignments: Assignment[] = []
  for (const line of lines) {
    const row = readRow(line)
    if (!row || row.state || assignments.some(previous => previous.endpoint === row.endpoint || (row.name && row.name === previous.name))) {
      throw new Error('Colab CLI returned an unrecognized or ambiguous assignment report.')
    }
    assignments.push(row)
  }
  return assignments
}

const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false } as const
const STRING: Schema = { type: 'string' }
const PUBLIC_ROW: Schema = { type: 'object', properties: { name: STRING, hardware: STRING, shape: STRING, variant: STRING },
  required: ['name', 'hardware', 'shape', 'variant'], additionalProperties: false }
const NULLABLE_ROW: Schema = { oneOf: [PUBLIC_ROW, { type: 'null' }] }
const render: ToolDefinition['output']['render'] = (_, value) => [{ type: 'text', text: JSON.stringify(value) }]

function publicRow(row: Assignment) {
  return { name: row.name!, hardware: row.hardware, shape: row.shape, variant: row.variant }
}

function noArgs(args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Reflect.ownKeys(args).length) throw new Error('This Colab tool takes no arguments.')
}

function parseAction(input: unknown): { action: Action; accelerator: Hardware; highMemory: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Reflect.ownKeys(input).some(key => key !== 'action' && key !== 'accelerator' && key !== 'highMemory')) {
    throw new Error('Provide a Colab runtime action. The target session comes from the component settings.')
  }
  const { action: value, accelerator: requested, highMemory = false } = input as Record<string, unknown>
  const action = ACTIONS.find(candidate => candidate === value)
  const accelerator = HARDWARE.find(candidate => candidate === (requested === undefined ? 'CPU' : requested))
  if (!action || !accelerator || typeof highMemory !== 'boolean') throw new Error('Invalid Colab runtime action or hardware selection.')
  if (action !== 'create' && (Object.hasOwn(input, 'accelerator') || Object.hasOwn(input, 'highMemory'))) throw new Error('Hardware options only apply to runtime creation.')
  if (highMemory && (accelerator === 'L4' || accelerator.startsWith('V'))) throw new Error('This accelerator has a fixed memory shape.')
  return { action, accelerator, highMemory }
}

export function createSessionTools(ctx: ColabToolContext): ToolDefinition[] {
  const { session } = ctx
  // A failed new command can allocate a VM before recording its name. Never repeat it automatically.
  let allocationUnconfirmed = false
  const call = (dir: string, signal: AbortSignal, args: string[], mutation = false) =>
    ctx.runner({ executable: ctx.executable, cwd: dir, signal, args: ['--auth=adc', ...args],
      budgetMs: mutation ? 120_000 : 15_000, remoteExecution: mutation })
  const list = async (dir: string, signal: AbortSignal) => readAssignments(await call(dir, signal, ['sessions']))

  const sessions: ToolDefinition = {
    name: 'colab_sessions', description: 'List named Colab runtimes. To select one, set session on the Google Colab component in DSH. Untracked runtimes can only be counted.',
    parameters: NO_ARGS, output: { schema: { type: 'object', properties: { sessions: { type: 'array', items: PUBLIC_ROW },
      unnamedAssignments: { type: 'integer' } }, required: ['sessions', 'unnamedAssignments'], additionalProperties: false }, render },
    async execute(args, exec) {
      noArgs(args)
      return ctx.runExclusive(exec, signal => ctx.withCli(signal, async dir => {
        const rows = await list(dir, signal)
        return { sessions: rows.filter(row => row.name !== null).map(publicRow), unnamedAssignments: rows.filter(row => row.name === null).length }
      }))
    },
  }
  const status: ToolDefinition = {
    name: 'colab_status', description: 'Inspect the configured named Colab runtime. Idle and busy are CLI tracking states.',
    parameters: NO_ARGS, output: { schema: { type: 'object', properties: { runtime: NULLABLE_ROW,
      state: { type: 'string', enum: ['not-listed', 'idle', 'busy'] } },
      required: ['runtime', 'state'], additionalProperties: false }, render },
    async execute(args, exec) {
      noArgs(args)
      ctx.requireSession()
      return ctx.runExclusive(exec, signal => ctx.withCli(signal, async dir => {
        const lines = observedLines(await call(dir, signal, ['status', `--session=${session}`]))
        if (lines.length === 1 && lines[0] === `[colab] Session '${session}' not found.`) return { runtime: null, state: 'not-listed' }
        const row = readRow(lines[0] ?? '')
        if (!row || row.name !== session || !row.state || lines.slice(1).some(line => !line.startsWith('  Last Execution: '))) {
          throw new Error('Colab CLI did not return a recognized status for the configured session.')
        }
        return { runtime: publicRow(row), state: row.state }
      }))
    },
  }
  const lifecycle: ToolDefinition = {
    name: 'colab_runtime', description: 'Create, stop or restart the kernel of the configured named Colab runtime only on user request. Creating can consume Compute Units. Stopping deletes VM files. Restarting clears kernel memory.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: [...ACTIONS] },
      accelerator: { type: 'string', enum: [...HARDWARE], description: 'Creation only. Defaults to CPU.' },
      highMemory: { type: 'boolean', description: 'Creation only. Request high RAM on supported hardware.' } },
      required: ['action'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { outcome: { type: 'string',
      enum: ['created', 'already-present', 'not-listed', 'stopped', 'kernel-restarted'] }, runtime: NULLABLE_ROW },
      required: ['outcome', 'runtime'], additionalProperties: false }, render },
    async execute(input, exec) {
      const { action, accelerator, highMemory } = parseAction(input)
      ctx.requireSession()
      const target = `Google Colab session "${session}"`
      const reason = action === 'create' ? `Allocate ${target} with ${accelerator} (${highMemory ? 'high RAM' : 'standard or accelerator default RAM'}). It can consume Compute Units until released.`
        : action === 'stop' ? `Stop and release ${target}. Running work ends and files on the VM may be lost. Download any needed results first.`
        : `Restart the kernel on ${target}. Running work is interrupted and in-memory variables are lost. The VM remains allocated and may consume Compute Units.`
      return ctx.runExclusive(exec, async signal => {
        await ctx.approve(exec, 'colab_runtime', reason, signal)
        return ctx.withCli(signal, async dir => {
          const before = await list(dir, signal)
          const current = before.find(row => row.name === session)
          if (action === 'create' && current) {
            allocationUnconfirmed = false
            return { outcome: 'already-present', runtime: publicRow(current) }
          }
          if (action !== 'create' && !current) return { outcome: 'not-listed', runtime: null }
          if (action === 'create' && allocationUnconfirmed) throw new Error('A previous Colab allocation is unconfirmed. Check active assignments before reloading the component and requesting another allocation.')
          const args = [action === 'create' ? 'new' : action, `--session=${session}`]
          if (action === 'create') {
            if (accelerator !== 'CPU') args.push(`--${accelerator.startsWith('V') ? 'tpu' : 'gpu'}=${accelerator}`)
            if (highMemory) args.push('--high-mem')
          }
          signal.throwIfAborted()
          if (action === 'create') allocationUnconfirmed = true
          try {
            const result = await call(dir, signal, args, true)
            const marker = action === 'create' ? '[colab] Session READY.' : '[colab] Session terminated.'
            if (action !== 'restart-kernel' && (result.truncated || !result.stdout.split(/\r?\n/).includes(marker))) throw new Error()
            const rows = await list(dir, signal)
            const updated = rows.find(row => row.name === session)
            if (action === 'stop' && !updated && !rows.some(row => row.endpoint === current?.endpoint)) return { outcome: 'stopped', runtime: null }
            if (action === 'restart-kernel' && updated && updated.endpoint === current?.endpoint) return { outcome: 'kernel-restarted', runtime: publicRow(updated) }
            if (action === 'create' && updated && !before.some(row => row.endpoint === updated.endpoint)) {
              allocationUnconfirmed = false
              return { outcome: 'created', runtime: publicRow(updated) }
            }
            throw new Error()
          } catch (error) {
            const retained = error instanceof ColabRunError && error.retainTemp
            throw new ColabRunError(`Colab ${action} outcome is unconfirmed. Inspect active assignments before requesting further changes.${retained ? ' Local process exit was not confirmed.' : ''}`, retained)
          }
        })
      })
    },
  }
  return [sessions, status, lifecycle]
}
