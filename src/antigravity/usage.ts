import { dirname } from 'node:path'
import type { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { assertSingleUser } from './access.js'
import type { Config } from './index.js'
import { resolveAgyExecutable } from './install.js'

const NAME = 'antigravity_usage'
const MAX_REPORT_BYTES = 64 * 1024
const USAGE_ERROR = 'Antigravity CLI did not return subscription quota. Check your sign-in in the official agy CLI and try again.'
const VERSION_ERROR = 'Subscription quota requires official Antigravity CLI 1.5.22 or newer. Update agy and try again.'

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export interface QuotaBucket {
  group: string
  window: string
  remainingFraction: number | null
  resetAt: string | null
}

/** Render only quota facts. The official envelope can include account identifiers and free-form text. */
export function parseSubscriptionQuota(text: string): QuotaBucket[] {
  if (Buffer.byteLength(text) > MAX_REPORT_BYTES) throw new Error(USAGE_ERROR)
  let report: unknown
  try { report = JSON.parse(text) } catch { throw new Error(USAGE_ERROR) }
  if (!record(report) || report.status !== 'SUCCESS' || !record(report.command) || report.command.name !== 'usage'
    || !record(report.command.data) || !Array.isArray(report.command.data.groups)) throw new Error(USAGE_ERROR)
  const buckets: QuotaBucket[] = []
  for (const [groupIndex, group] of report.command.data.groups.entries()) {
    if (!record(group) || !Array.isArray(group.buckets)) throw new Error(USAGE_ERROR)
    for (const [bucketIndex, bucket] of group.buckets.entries()) {
      if (!record(bucket)) throw new Error(USAGE_ERROR)
      const id = typeof bucket.id === 'string' ? bucket.id : ''
      const groupName = id.startsWith('gemini-') ? 'Gemini' : id.startsWith('3p-') ? 'Third-party models' : `Group ${groupIndex + 1}`
      const window = typeof bucket.window === 'string' && /^(?:\d{1,3}[hmdw]|hourly|daily|weekly|monthly|five_hour|five-hour)$/i.test(bucket.window)
        ? bucket.window : `Window ${bucketIndex + 1}`
      const fraction = bucket.remaining_fraction
      const reset = typeof bucket.reset_time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(bucket.reset_time)
        ? Date.parse(bucket.reset_time) : NaN
      buckets.push({
        group: groupName, window,
        remainingFraction: typeof fraction === 'number' && fraction >= 0 && fraction <= 1 ? fraction : null,
        resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString() : null,
      })
    }
  }
  return buckets
}

type Subprocess = Pick<SubprocessRuntime, 'spawn'>

async function readOutput(stdout: Readable) {
  const buffer = Buffer.alloc(MAX_REPORT_BYTES)
  let size = 0
  for await (const chunk of stdout) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    if (bytes.length > buffer.length - size) throw new Error(USAGE_ERROR)
    bytes.copy(buffer, size)
    size += bytes.length
  }
  return buffer.toString('utf8', 0, size)
}

async function untilAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let stop!: () => void
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  try { return await Promise.race([work, aborted]) }
  finally { signal.removeEventListener('abort', stop) }
}

async function run(subprocess: Subprocess, executable: string, args: string[], signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  deadline.throwIfAborted()
  let handle: SubprocessHandle
  try {
    handle = subprocess.spawn({ argv: [executable, ...args], cwd: dirname(executable), signal: deadline, graceMs: 750,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } })
  } catch { throw new Error(USAGE_ERROR) }
  try {
    // The CLI can print account information. Drain diagnostics without retaining or spilling them.
    handle.stderr?.on('error', () => {}).resume()
    const exited = handle.done.then(({ exitCode }) => { if (exitCode !== 0) throw new Error(USAGE_ERROR) })
    const output = handle.stdout ? readOutput(handle.stdout) : Promise.reject(new Error(USAGE_ERROR))
    const [text] = await untilAbort(deadline, Promise.all([output, exited]))
    deadline.throwIfAborted()
    return text
  } catch {
    deadline.throwIfAborted()
    throw new Error(USAGE_ERROR)
  } finally {
    handle.stdout?.destroy()
    handle.stderr?.destroy()
    try { handle.terminate() } catch { /* Observe the managed range even if termination reports an error. */ }
    const shutdown = AbortSignal.timeout(5_000)
    let exited = false
    try { exited = await untilAbort(shutdown, handle.waitForExit(shutdown)) } catch { /* The range could still be alive. */ }
    if (!exited) {
      throw new Error('Could not confirm exit of the Antigravity quota command.')
    }
  }
}

export async function readSubscriptionQuota(subprocess: Subprocess, executable: string, signal: AbortSignal) {
  // Older versions have no usage subcommand. Do not hand positional text to an unknown CLI.
  const stamp = (await run(subprocess, executable, ['--version'], signal)).trim()
  if (!/^\d+\.\d+\.\d+$/.test(stamp)) throw new Error(VERSION_ERROR)
  const [major = 0, minor = 0, patch = 0] = stamp.split('.').map(Number)
  if (major < 1 || (major === 1 && (minor < 5 || (minor === 5 && patch < 22)))) throw new Error(VERSION_ERROR)
  return parseSubscriptionQuota(await run(subprocess, executable, ['usage', '--json'], signal))
}

const nullableNumber: ToolDefinition['output']['schema'] = { oneOf: [{ type: 'number' }, { type: 'null' }] }
const nullableString: ToolDefinition['output']['schema'] = { oneOf: [{ type: 'string' }, { type: 'null' }] }

export function mountUsageTool(ctx: Context, config: Config): void {
  const lifecycle = new AbortController()
  let pending: Promise<unknown> | undefined
  const tool: ToolDefinition = {
    name: NAME,
    description: 'Read current Antigravity subscription quota only when the user asks to refresh it. Requires one-time approval. Do not poll or run as a preflight.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', required: ['buckets'], additionalProperties: false, properties: {
        buckets: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['group', 'window', 'remainingFraction', 'resetAt'],
          properties: { group: { type: 'string' }, window: { type: 'string' }, remainingFraction: nullableNumber, resetAt: nullableString } } },
      } }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!record(args) || Object.keys(args).length > 0) throw new Error('antigravity_usage takes no arguments.')
      assertSingleUser(config, exec.agent, ctx.invocation?.peer.principal.kind)
      const agent = exec.agent
      const approval = ctx.get('approval')
      if (!agent || !approval) throw new Error('An interactive DSH approval is required to refresh subscription quota.')
      if (pending) throw new Error('An Antigravity quota request is already in progress.')
      const signal = AbortSignal.any([lifecycle.signal, exec.signal])
      const task = Promise.resolve().then(async () => {
        signal.throwIfAborted()
        const approvalSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
        const decision = await approval.request({ agent, callId: exec.callId, toolName: NAME, signal: approvalSignal,
          reason: 'Read the current Antigravity subscription quota through your local Google CLI and return it in this conversation.' })
        if (decision !== 'allowed-once' || approvalSignal.aborted || !ctx.get('approval')) throw new Error('Quota refresh did not receive one-time approval.')
        assertSingleUser(config, agent, ctx.invocation?.peer.principal.kind)
        const executable = await resolveAgyExecutable(config.executable, signal)
        return { buckets: await readSubscriptionQuota(ctx.subprocess, executable, signal) }
      })
      pending = task
      try { return await task } finally { pending = undefined }
    },
  }
  ctx.effect(function* () {
    yield ctx.tools.register(tool)
    yield async () => { lifecycle.abort(); await pending?.catch(() => {}) }
  }, 'Antigravity manual subscription quota')
}
