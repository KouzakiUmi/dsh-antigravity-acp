import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ResolvedSubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { describe, expect, it, vi } from 'vitest'
import { createAntigravityProvider, PROVIDER } from '../src/antigravity/runtime.js'

function fixture(singleUser = true) {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const stderr = new PassThrough()
  const writes: Record<string, unknown>[] = []
  stdin.on('data', data => writes.push(JSON.parse(data.toString())))
  let rejectExit!: (error: Error) => void
  const done = new Promise<Awaited<SubprocessHandle['done']>>((_, reject) => { rejectExit = reject })
  const waitForExit = vi.fn(async () => true)
  const handle: SubprocessHandle = { stdin, stdout, stderr, done, terminate: vi.fn(),
    waitForExit, collected: {}, control: undefined }
  const executable = join(process.cwd(), 'official', process.platform === 'win32' ? 'agy.exe' : 'agy')
  const spawn = vi.fn((_spec: SubprocessSpawnSpec) => handle)
  const resolveExecutable = vi.fn(async () => executable)
  const approve = vi.fn<ApprovalService['request']>(async () => 'allowed-once')
  const approval = { request: approve }
  const principalKind = vi.fn<() => string | undefined>(() => undefined)
  const component = createAntigravityProvider({ singleUser, executable: '' }, {
    subprocess: { spawn }, resolveExecutable, approval: () => approval, principalKind,
  })
  const start = component.provider.start!
  const controller = new AbortController()
  const messages = vi.fn<() => unknown[]>(() => [])
  const parent = { id: 'parent', session: { header: {}, deriveMessages: messages } } as unknown as ResolvedSubagentStartRequest['parent']
  const request: ResolvedSubagentStartRequest = { parent, cwd: process.cwd(), signal: controller.signal,
    prompt: [{ type: 'text', text: 'Check the sample.' }] }
  const send = (fields: Record<string, unknown>) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\n')
  const begin = () => {
    send({ id: 1, result: { protocolVersion: 1 } })
    send({ id: 2, result: { sessionId: 'official-task' } })
  }
  return { start, component, spawn, resolveExecutable, executable, approve, principalKind, messages, handle, rejectExit, waitForExit,
    request, controller, send, begin, writes }
}

describe('one-shot Antigravity subagent provider', () => {
  it('blocks unconfirmed deployments, known guest inputs and RPC callers before resolving or installing the CLI', async () => {
    const shared = fixture(false)
    await expect(shared.start(shared.request)).rejects.toThrow(/single-user/)
    expect(shared.resolveExecutable).not.toHaveBeenCalled()
    const h = fixture()
    h.principalKind.mockReturnValueOnce('guest')
    await expect(h.start(h.request)).rejects.toThrow(/single-user/)
    h.messages.mockReturnValueOnce([{ role: 'user', source: { kind: 'user', principal: { kind: 'guest' } } }])
    await expect(h.start(h.request)).rejects.toThrow(/another DSH principal/)
    const child = { id: 'worker', ctx: { get: () => ({ get: () => h.request.parent }) },
      session: { header: { parentSession: 'parent' }, deriveMessages: () => [] } } as unknown as typeof h.request.parent
    h.messages.mockReturnValueOnce([{ role: 'user', source: { kind: 'retry', principal: { kind: 'guest' } } }])
    await expect(h.start({ ...h.request, parent: child })).rejects.toThrow(/another DSH principal/)
    await expect(h.start({ ...h.request, prompt: [] })).rejects.toThrow(/non-empty/)
    expect(h.resolveExecutable).not.toHaveBeenCalled()
    expect(h.spawn).not.toHaveBeenCalled()
  })

  it('can be selected by OAR, launches only agy acp and authenticates no account', async () => {
    const h = fixture()
    expect(h.component.provider).toMatchObject({ name: PROVIDER, inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false } })
    expect(h.component.provider.prepareContinuable).toBeUndefined()
    const activation = await h.start(h.request)
    expect(h.spawn.mock.calls[0]?.[0]).toMatchObject({ argv: [h.executable, 'acp'], cwd: h.request.cwd })
    await expect(h.start(h.request)).rejects.toThrow(/already running/)
    h.begin()
    h.send({ method: 'session/request_permission', id: 'ask', params: { sessionId: 'official-task',
      toolCall: { toolCallId: 'tool-1', title: 'Write sample.txt' },
      options: [{ kind: 'allow_once', optionId: 'once' }, { kind: 'reject_once', optionId: 'reject' }] } })
    await vi.waitFor(() => expect(h.writes).toContainEqual({ id: 'ask', jsonrpc: '2.0',
      result: { outcome: { outcome: 'selected', optionId: 'once' } } }))
    const ask = h.approve.mock.calls[0]?.[0]
    expect(ask?.agent).toBe(h.request.parent)
    expect(ask?.reason).not.toContain('sample.txt')
    expect(ask?.displayReason?.en).toContain('sample.txt')
    h.send({ method: 'session/update', params: { sessionId: 'official-task', update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Sample checked.' },
    } } })
    h.send({ id: 3, result: { stopReason: 'end_turn' } })
    await expect(activation.result).resolves.toEqual({ output: [{ type: 'text', text: 'Sample checked.' }], stopReason: 'completed' })
    await activation.dispose()
    expect(h.waitForExit).toHaveBeenCalledTimes(1)
  })

  it('cancels through the current session on unload and proves process range exit before releasing it', async () => {
    const h = fixture()
    h.waitForExit.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const activation = await h.start(h.request)
    h.begin()
    await h.component.dispose()
    expect(h.writes).toContainEqual({ method: 'session/cancel', jsonrpc: '2.0', params: { sessionId: 'official-task' } })
    expect(h.handle.terminate).toHaveBeenCalledOnce()
    await expect(activation.result).resolves.toMatchObject({ stopReason: 'aborted' })
    await activation.dispose()
    expect(h.waitForExit).toHaveBeenCalledTimes(2)
    await expect(h.start(h.request)).rejects.toThrow()
  })

  it('reports official authentication-required without starting login or exposing errors', async () => {
    const h = fixture()
    const activation = await h.start(h.request)
    h.send({ id: 1, result: { protocolVersion: 1 } })
    h.send({ id: 2, error: { code: -32000, message: 'RAW-TOKEN-DO-NOT-PUBLISH' } })
    const outcome = await activation.result
    expect(outcome).toMatchObject({ output: [], stopReason: 'error', diagnostic: expect.stringMatching(/official agy CLI/) })
    expect(outcome.diagnostic).not.toContain('RAW-TOKEN')
    expect(h.writes.map(frame => frame.method)).toEqual(['initialize', 'session/new'])
    expect(h.spawn).toHaveBeenCalledOnce()
  })

  it('does not release the installation to a second task if a process is still unaccounted for', async () => {
    const h = fixture()
    h.waitForExit.mockResolvedValue(false)
    const activation = await h.start(h.request)
    h.rejectExit(new Error('RAW-DIAGNOSTIC'))
    await expect(activation.result).resolves.toMatchObject({ stopReason: 'error', diagnostic: expect.stringMatching(/exit was not confirmed/) })
    await expect(activation.dispose()).rejects.toThrow(/not confirmed/)
    await expect(h.start(h.request)).rejects.toThrow(/not be confirmed/)
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })
})
