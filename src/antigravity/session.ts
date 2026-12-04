import type { Readable, Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'

const FRAME_LIMIT = 4 * 1024 * 1024
const ANSWER_LIMIT = 2 * 1024 * 1024
const STARTUP_TIMEOUT = 120_000
const STOP_REASONS = ['end_turn', 'cancelled', 'max_tokens', 'max_turn_requests', 'refusal'] as const
type StopReason = typeof STOP_REASONS[number]
type RpcId = string | number
type Json = Record<string, unknown>

/** Contains only local diagnostic text, never the remote error, task, or CLI output. */
export class AcpSessionError extends Error {}

export interface AcpSessionOptions {
  stdin: Writable
  stdout: Readable
  cwd: string
  task: string
  clientVersion: string
  signal: AbortSignal
  /** The description is intended only for the interactive approval display. */
  approve: (description: string, signal: AbortSignal) => Promise<boolean>
}

function object(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
}

function rpcId(value: unknown): value is RpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))
}

/** ACP is NDJSON. Bound incomplete frames before decoding, including across split UTF-8 sequences. */
function frameReader(receive: (message: Json) => void) {
  let frame = Buffer.alloc(4096)
  let length = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  return (chunk: Buffer) => {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start)
      const end = newline === -1 ? chunk.length : newline
      const size = length + end - start
      if (size > FRAME_LIMIT) throw new Error('ACP frame exceeded the size limit.')
      if (size > frame.length) {
        const next = Buffer.allocUnsafe(Math.min(FRAME_LIMIT, Math.max(size, frame.length * 2)))
        frame.copy(next, 0, 0, length)
        frame = next
      }
      chunk.copy(frame, length, start, end)
      length = size
      if (newline === -1) break
      if (length) receive(object(JSON.parse(decoder.decode(frame.subarray(0, length)))))
      length = 0
      start = end + 1
    }
  }
}

function displayText(text: string) {
  return stripVTControlCharacters(text).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
}

function permissionDescription(params: Json): string | undefined {
  // ACP v1 has toolCall. Newer agents may wrap the same call under subject.
  const subject = object(params.subject)
  const call = object(params.toolCall ?? (subject.type === 'tool_call' ? subject.toolCall : undefined))
  if (typeof call.toolCallId !== 'string' || !call.toolCallId) return undefined
  const title = typeof call.title === 'string' ? call.title : params.title
  if (typeof title !== 'string' || !displayText(title)) return undefined
  const detail = call.rawInput === undefined ? '' : displayText(JSON.stringify(call.rawInput))
  // Do not offer an approval for undisplayed, truncated arguments.
  const description = displayText(title) + (detail ? '\n' + detail : '')
  return description.length <= 8_192 ? description : undefined
}

/** One new session and one task. The owner always reaps the CLI after this promise settles. */
export function runAcpSession(options: AcpSessionOptions): Promise<{ text: string; stopReason: StopReason }> {
  const { stdin, stdout, signal } = options
  return new Promise((resolve, reject) => {
    let stage: 'initialize' | 'session/new' | 'session/prompt' = 'initialize'
    let expectedId = 0
    let sessionId: string | undefined
    let ended = false
    let answer = ''
    let answerBytes = 0
    let lastMessage: string | undefined
    const permissions = new Map<RpcId, AbortController>()
    const cancelled = { outcome: { outcome: 'cancelled' } }
    const startup = setTimeout(() => fail('Antigravity ACP session startup timed out.'), STARTUP_TIMEOUT)
    startup.unref()

    function send(message: Json) {
      if (ended) return
      try {
        if (stdin.destroyed || stdin.writableEnded || stdin.writableLength > FRAME_LIMIT) throw new Error()
        stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
      } catch { fail('Antigravity ACP input closed.') }
    }
    function request(method: typeof stage, params: Json) {
      stage = method
      send({ id: ++expectedId, method, params })
    }
    function finish() {
      ended = true
      clearTimeout(startup)
      signal.removeEventListener('abort', onAbort)
      stdout.off('data', onData)
      stdout.off('end', onClosed)
      stdout.off('close', onClosed)
      for (const approval of permissions.values()) approval.abort()
      permissions.clear()
      // Closing a pipe during process teardown can emit EPIPE after the RPC result.
      // Keep an error observer until close without retaining the task or approval state.
      for (const stream of [stdin, stdout]) {
        stream.off('error', onClosed)
        if (!stream.closed) {
          const ignore = () => {}
          stream.on('error', ignore)
          stream.once('close', () => stream.off('error', ignore))
        }
      }
    }
    function fail(message: string) {
      if (ended) return
      finish()
      reject(new AcpSessionError(message))
    }
    function onClosed() { fail('Antigravity ACP disconnected; prior actions may have completed.') }
    function cancelApproval(id: RpcId) {
      const pending = permissions.get(id)
      if (!pending) return
      permissions.delete(id)
      pending.abort()
      send({ id, result: cancelled })
    }
    function onAbort() {
      if (ended) return
      if (sessionId) send({ method: 'session/cancel', params: { sessionId } })
      for (const id of permissions.keys()) cancelApproval(id)
      fail('Antigravity ACP task was cancelled; prior actions may have completed.')
    }

    function permission(id: RpcId, params: Json) {
      if (permissions.has(id)) return fail('Antigravity ACP repeated an outstanding permission request.')
      if (!sessionId || stage !== 'session/prompt' || params.sessionId !== sessionId || !Array.isArray(params.options)) {
        return send({ id, result: cancelled })
      }
      const choices = params.options.map(object)
      const ids = choices.map(choice => choice.optionId)
      if (ids.some(key => typeof key !== 'string' || !key) || new Set(ids).size !== ids.length) {
        return send({ id, result: cancelled })
      }
      const allowOnce = choices.find(choice => choice.kind === 'allow_once')
      const rejectOnce = choices.find(choice => choice.kind === 'reject_once')
      const selected = (optionId: unknown) => ({ outcome: { outcome: 'selected', optionId } })
      const denial = rejectOnce ? selected(rejectOnce.optionId) : cancelled
      const description = permissionDescription(params)
      if (!allowOnce || !description || permissions.size >= 32) return send({ id, result: denial })
      const approval = new AbortController()
      permissions.set(id, approval)
      const respond = (approved: boolean) => {
        if (ended || approval.signal.aborted || !permissions.delete(id)) return
        send({ id, result: approved ? selected(allowOnce.optionId) : denial })
      }
      void Promise.resolve().then(() => !approval.signal.aborted && options.approve(description, approval.signal))
        .then(value => respond(value === true), () => respond(false))
    }

    function update(params: Json) {
      if (stage !== 'session/prompt' || params.sessionId !== sessionId) return
      const event = object(params.update)
      const content = object(event.content)
      if (event.sessionUpdate !== 'agent_message_chunk' || content.type !== 'text' || typeof content.text !== 'string' || !content.text) return
      if (typeof event.messageId === 'string' && lastMessage !== event.messageId) {
        // Prefer the final assistant message when the agent supplies message boundaries.
        lastMessage = event.messageId
        answer = ''
        answerBytes = 0
      }
      answerBytes += Buffer.byteLength(content.text)
      if (answerBytes > ANSWER_LIMIT) return fail('Antigravity ACP answer exceeded the size limit.')
      answer += content.text
    }

    function receive(message: Json) {
      if (ended) return
      if (message.jsonrpc !== '2.0') return fail('Invalid Antigravity ACP protocol frame.')
      if (typeof message.method === 'string') {
        const params = object(message.params)
        if (!('id' in message)) {
          if (message.method === 'session/update') update(params)
          if (message.method === '$/cancel_request' && rpcId(params.requestId)) cancelApproval(params.requestId)
          return
        }
        if (!rpcId(message.id)) return fail('Invalid Antigravity ACP request identifier.')
        if (message.method === 'session/request_permission') return permission(message.id, params)
        return send({ id: message.id, error: { code: -32601, message: 'Client method unavailable' } })
      }
      if (message.id !== expectedId) return
      if ('error' in message) {
        return fail(object(message.error).code === -32000
          ? 'Antigravity requires login. Sign in using the official agy CLI and retry.'
          : 'Antigravity ACP rejected ' + stage + '. Check the official CLI for details.')
      }
      const result = object(message.result)
      if (stage === 'initialize') {
        if (result.protocolVersion !== 1) return fail('Antigravity CLI does not support ACP protocol v1.')
        request('session/new', { cwd: options.cwd, mcpServers: [] })
      } else if (stage === 'session/new') {
        if (typeof result.sessionId !== 'string' || !result.sessionId) return fail('Antigravity returned no ACP session ID.')
        clearTimeout(startup)
        sessionId = result.sessionId
        request('session/prompt', { sessionId, prompt: [{ type: 'text', text: options.task }] })
      } else {
        const stopReason = STOP_REASONS.find(reason => reason === result.stopReason)
        if (!stopReason) return fail('Antigravity returned an unknown task outcome.')
        for (const id of permissions.keys()) cancelApproval(id)
        if (ended) return
        finish()
        resolve({ text: answer, stopReason })
      }
    }
    const readFrames = frameReader(receive)
    function onData(chunk: Buffer | string) {
      try { readFrames(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) }
      catch { fail('Invalid or oversized Antigravity ACP protocol frame.') }
    }
    stdout.on('data', onData)
    stdout.once('end', onClosed)
    stdout.once('close', onClosed)
    stdin.on('error', onClosed)
    stdout.on('error', onClosed)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) return onAbort()
    if (stdout.destroyed || stdout.readableEnded) return onClosed()
    request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: {
      name: 'dsh-google-one', version: options.clientVersion,
    } })
  })
}
