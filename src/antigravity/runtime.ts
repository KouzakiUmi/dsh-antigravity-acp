import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { isAbsolute } from 'node:path'
import type { ResolvedSubagentStartRequest, SubagentProvider, SubagentResult, SubagentRun } from '@deepseek-ai/dsh-subagent'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import { assertSingleUser } from './access.js'
import { AcpSessionError, runAcpSession } from './session.js'

const CLIENT_VERSION: string = createRequire(import.meta.url)('../../package.json').version
export const PROVIDER = 'google-one-antigravity'

interface Services {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  resolveExecutable: (configured: string, signal: AbortSignal) => Promise<string>
  approval: () => Pick<ApprovalService, 'request'> | undefined
  principalKind: () => string | undefined
}

function taskText(input: ResolvedSubagentStartRequest['prompt']): string {
  const parts: string[] = []
  let bytes = 0
  for (const part of input) {
    if (part.type !== 'text') throw new Error('Antigravity delegation accepts a self-contained text task.')
    bytes += Buffer.byteLength(part.text) + 1
    if (bytes > 128 * 1024) throw new Error('Antigravity task exceeds 128 KiB.')
    parts.push(part.text)
  }
  const task = parts.join('\n')
  if (!task.trim()) throw new Error('Antigravity requires a non-empty task.')
  return task
}

/** Close the protocol first, then terminate the entire owned process range.
 * done alone describes the top-level process, which can leave descendants. */
async function releaseProcess(handle: SubprocessHandle): Promise<boolean> {
  // Keep a late broken-pipe event from escaping after the wire removes its listener.
  handle.stdin?.on('error', () => {})
  handle.stdout?.on('error', () => {}).resume()
  try {
    handle.stdin?.end()
    if (await handle.waitForExit(AbortSignal.timeout(1_000))) return true
  } catch { /* Continue to managed termination. */ }
  try {
    handle.terminate()
    return await handle.waitForExit(AbortSignal.timeout(7_000))
  } catch { return false }
}

async function drive(handle: SubprocessHandle, request: ResolvedSubagentStartRequest, task: string,
  signal: AbortSignal, services: Services): Promise<SubagentResult> {
  const sessionLifetime = new AbortController()
  const sessionSignal = AbortSignal.any([signal, sessionLifetime.signal])
  try {
    // Some providers return a handle before an asynchronous spawn failure. Always observe done.
    const closed = handle.done.then(() => { throw new Error('ACP process exited.') },
      () => { throw new Error('ACP process could not start.') })
    void closed.catch(() => {})
    if (!handle.stdin || !handle.stdout) throw new Error('ACP transport unavailable.')
    const wire = runAcpSession({ clientVersion: CLIENT_VERSION, cwd: request.cwd, task, signal: sessionSignal,
      stdin: handle.stdin, stdout: handle.stdout,
      async approve(description, pending) {
        const approval = services.approval()
        if (!approval || pending.aborted) return false
        const approvalSignal = AbortSignal.any([pending, AbortSignal.timeout(120_000)])
        try {
          const answer = await approval.request({ agent: request.parent, toolName: PROVIDER,
            reason: 'Antigravity requested permission for one action.',
            displayReason: { en: description }, signal: approvalSignal })
          return !approvalSignal.aborted && !!services.approval() && answer === 'allowed-once'
        } catch { return false }
      },
    })
    const { text, stopReason } = await Promise.race([wire, closed])
    const reasons = { end_turn: 'completed', cancelled: 'aborted', max_tokens: 'max-tokens',
      refusal: 'refusal', max_turn_requests: 'error' } as const
    return { output: text ? [{ type: 'text', text }] : [],
      stopReason: signal.aborted ? 'aborted' : reasons[stopReason],
      ...(stopReason === 'max_turn_requests' ? { diagnostic: 'Antigravity reached the task request limit.' } : {}) }
  } catch (error) {
    return signal.aborted ? { output: [], stopReason: 'aborted', diagnostic: 'Antigravity task was cancelled. Earlier actions may have completed.' } : { output: [], stopReason: 'error',
      diagnostic: error instanceof AcpSessionError ? error.message : 'Antigravity ACP could not complete the task. Check the official CLI installation and sign-in.' }
  } finally {
    sessionLifetime.abort()
  }
}

export function createAntigravityProvider(config: { executable?: string; singleUser?: boolean }, services: Services) {
  const lifetime = new AbortController()
  let active: Promise<void> | undefined
  let blocked = false

  const provider: SubagentProvider = {
    name: PROVIDER,
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    inheritsParentContext: false,
    async start(request) {
      assertSingleUser(config, request.parent, services.principalKind())
      if (!isAbsolute(request.cwd)) throw new Error('Antigravity requires an absolute DSH task workspace.')
      const task = taskText(request.prompt)
      if (blocked) throw new Error('Previous Antigravity process exit could not be confirmed. Check the CLI before restarting the component.')
      if (active) throw new Error('An Antigravity task is already running in this installation.')
      const stopping = new AbortController()
      const signal = AbortSignal.any([request.signal, stopping.signal, lifetime.signal])
      signal.throwIfAborted()
      let markSettled!: () => void
      active = new Promise<void>(resolve => { markSettled = resolve })
      function release() { active = undefined; markSettled() }
      try {
        const executable = await services.resolveExecutable(config.executable ?? '', signal)
        signal.throwIfAborted()
        if (!isAbsolute(executable)) throw new Error('Antigravity requires a verified native CLI executable.')
        let handle: SubprocessHandle
        try {
          handle = services.subprocess.spawn({ argv: [executable, 'acp'], cwd: request.cwd,
            stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 2_000 })
        } catch { throw new Error('Could not start the official Antigravity CLI.') }
        // Discard native diagnostics; the ACP layer owns the user-visible diagnostics.
        handle.stderr?.on('error', () => {}).resume()
        let unconfirmed = false
        const result = drive(handle, request, task, signal, services).then(async (outcome): Promise<SubagentResult> => {
          if (await releaseProcess(handle)) return outcome
          blocked = true
          unconfirmed = true
          return { output: outcome.output, stopReason: 'error', diagnostic: 'Antigravity process exit was not confirmed. The task may be partially complete.' }
        }).finally(release)
        return { id: randomUUID() as SubagentRun['id'], result, async dispose() {
          stopping.abort()
          await result
          if (unconfirmed) throw new Error('Antigravity process exit was not confirmed.')
        } }
      } catch (error) { release(); throw error }
    },
  }
  return { provider, async dispose() {
    lifetime.abort()
    await active
    if (blocked) throw new Error('Antigravity process exit was not confirmed.')
  } }
}
