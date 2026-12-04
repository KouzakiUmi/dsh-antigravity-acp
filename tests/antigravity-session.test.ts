import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { AcpSessionError, runAcpSession, type AcpSessionOptions } from '../src/antigravity/session.js'

const task = 'Check the example file'
const cwd = process.cwd()
const joinWire = (message: unknown) => Buffer.from(JSON.stringify(message) + '\n')

function harness(approve: AcpSessionOptions['approve'] = async () => false) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const writes: Record<string, unknown>[] = []
  stdin.on('data', (chunk: Buffer) => writes.push(JSON.parse(chunk.toString())))
  const controller = new AbortController()
  const done = runAcpSession({ stdin, stdout, task, cwd, clientVersion: '0.1.5', signal: controller.signal, approve })
  const send = (message: Record<string, unknown>) => stdout.write(joinWire({ jsonrpc: '2.0', ...message }))
  const result = (id: number, value: unknown) => send({ id, result: value })
  const start = () => {
    result(1, { protocolVersion: 1 })
    result(2, { sessionId: 'this-session' })
  }
  const permit = (id: number, options: unknown[], sessionId = 'this-session') => {
    send({ method: 'session/request_permission', id, params: { sessionId,
      toolCall: { toolCallId: 'edit-1', title: 'Edit example.txt', rawInput: { path: 'example.txt' } }, options,
    } })
  }
  const update = (sessionUpdate: string, text: string, messageId?: string, sessionId = 'this-session') => {
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, messageId, content: { type: 'text', text } } } })
  }
  return { done, stdin, stdout, controller, send, writes, result, start, permit, update }
}

const choices = [
  { optionId: 'forever', name: 'Always', kind: 'allow_always' }, { optionId: 'once', name: 'Once', kind: 'allow_once' },
  { optionId: 'no', name: 'Deny', kind: 'reject_once' },
]
const response = (id: number, optionId: string) => ({ id, jsonrpc: '2.0', result: { outcome: { outcome: 'selected', optionId } } })
const cancelled = { outcome: { outcome: 'cancelled' } }

describe('Antigravity task ACP', () => {
  it('opens exactly one official session as DSH, sends one standalone text task and returns only its visible answer', async () => {
    const h = harness()
    h.start()
    expect(h.writes).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: {
        name: 'dsh-google-one', version: '0.1.5',
      } } },
      { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } },
      { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'this-session', prompt: [{ type: 'text', text: task }] } },
    ])
    h.update('agent_message_chunk', 'Another task', undefined, 'other-session')
    h.update('agent_message_chunk', 'Starting review', 'first')
    h.update('agent_message_chunk', 'Task ', 'answer')
    h.update('agent_thought_chunk', 'Private reasoning', 'thought')
    h.update('agent_message_chunk', 'completed.', 'answer')
    h.result(3, { stopReason: 'end_turn' })
    await expect(h.done).resolves.toEqual({ text: 'Task completed.', stopReason: 'end_turn' })
  })

  it('keeps split multibyte characters, CRLF and multiple frames intact; accepts a partial answer with its real stop reason', async () => {
    const h = harness()
    h.start()
    const chunk = joinWire({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'this-session',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '测试' } } } })
    const split = chunk.indexOf(Buffer.from('测')) + 1
    h.stdout.write(chunk.subarray(0, split))
    const end = joinWire({ jsonrpc: '2.0', id: 3, result: { stopReason: 'max_tokens' } })
    h.stdout.write(Buffer.concat([chunk.subarray(split, -1), Buffer.from('\r\n'), end]))
    await expect(h.done).resolves.toEqual({ text: '测试', stopReason: 'max_tokens' })
  })

  it.each([true, false])('honors a live individual approval of %s only once', async (decision) => {
    const approve = vi.fn(async () => decision)
    const h = harness(approve)
    h.start()
    h.permit(10, choices)
    await vi.waitFor(() => expect(h.writes).toContainEqual(response(10, decision ? 'once' : 'no')))
    expect(approve.mock.calls).toHaveLength(1)
    expect(approve).toHaveBeenCalledWith(expect.stringContaining('example.txt'), expect.any(AbortSignal))
    h.result(3, { stopReason: 'end_turn' })
    await h.done
  })

  it('rejects missing/ambiguous one-time choices, foreign work and unadvertised client methods', async () => {
    const approve = vi.fn(async () => true)
    const h = harness(approve)
    h.start()
    h.permit(10, [choices[0], choices[2]])
    h.permit(11, choices, 'foreign')
    h.permit(12, [choices[0], { ...choices[1], optionId: 'forever' }])
    h.send({ method: 'terminal/create', params: { sessionId: 'this-session' }, id: 13 })
    expect(h.writes[3]).toEqual(response(10, 'no'))
    for (const id of [11, 12]) expect(h.writes).toContainEqual({ id, jsonrpc: '2.0', result: cancelled })
    expect(h.writes.at(-1)).toMatchObject({ id: 13, error: { code: -32601 } })
    expect(approve).not.toHaveBeenCalled()
    h.result(3, { stopReason: 'end_turn' })
    await h.done
  })

  it('cancels the running prompt and pending approvals and ignores late decisions', async () => {
    let pendingSignal: AbortSignal | undefined
    let release: (approved: boolean) => void = () => {}
    const h = harness((_description, signal) => {
      pendingSignal = signal
      return new Promise(resolve => { release = resolve })
    })
    h.start()
    h.permit(10, choices)
    await vi.waitFor(() => expect(pendingSignal).toBeDefined())
    h.controller.abort()
    await expect(h.done).rejects.toThrow(/cancelled/)
    expect(pendingSignal!.aborted).toBe(true)
    expect(h.writes.slice(3)).toEqual([
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'this-session' } },
      { jsonrpc: '2.0', id: 10, result: cancelled },
    ])
    release(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(h.writes).toHaveLength(5)
  })

  it('retains no upstream error text and never sends a prompt after failing the handshake or login', async () => {
    const h = harness()
    h.result(1, { protocolVersion: 2 })
    await expect(h.done).rejects.toThrow(/protocol v1/)
    expect(h.writes).toHaveLength(1)
    const login = harness()
    login.result(1, { protocolVersion: 1 })
    login.send({ id: 2, error: { code: -32000, message: 'private-account-marker' } })
    await expect(login.done).rejects.toThrow(/^Antigravity requires login\. Sign in using the official agy CLI and retry\.$/)
    expect(login.writes).toHaveLength(2)
  })

  it('withdraws an individual permission without affecting a sibling permission or the task', async () => {
    const decisions: ((allowed: boolean) => void)[] = []
    const signals: AbortSignal[] = []
    const h = harness((_description, pending) => {
      signals.push(pending)
      return new Promise(resolve => decisions.push(resolve))
    })
    h.start()
    h.permit(30, choices)
    h.permit(31, choices)
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    h.send({ method: '$/cancel_request', params: { requestId: 30 } })
    expect(signals.map(pending => pending.aborted)).toEqual([true, false])
    for (const decide of decisions) decide(true)
    await vi.waitFor(() => expect(h.writes).toContainEqual(response(31, 'once')))
    expect(h.writes.filter(frame => frame.id === 30)).toEqual([{ jsonrpc: '2.0', id: 30, result: cancelled }])
    h.result(3, { stopReason: 'end_turn' })
    await h.done
  })

  it('bounds oversized incomplete frames and stops on EOF instead of retrying a task', async () => {
    const oversized = harness()
    oversized.stdout.write(Buffer.alloc(4 * 1024 * 1024, 65))
    oversized.stdout.write(Buffer.from('x'))
    await expect(oversized.done).rejects.toThrow(/oversized/)
    const dropped = harness()
    dropped.start()
    dropped.stdout.end()
    await expect(dropped.done).rejects.toThrow(AcpSessionError)
    expect(dropped.writes.filter(frame => frame.method === 'session/prompt')).toHaveLength(1)
  })
})
