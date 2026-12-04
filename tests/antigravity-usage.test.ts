import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveAgyExecutable } from '../src/antigravity/install.js'
import { mountUsageTool, parseSubscriptionQuota, readSubscriptionQuota } from '../src/antigravity/usage.js'

vi.mock('../src/antigravity/install.js', () => ({ resolveAgyExecutable: vi.fn() }))
const executable = join(process.cwd(), 'agy')
const privateValue = 'private-account@example.invalid'
const report = JSON.stringify({
  status: 'SUCCESS', email: privateValue, response: privateValue,
  command: { name: 'usage', data: { groups: [
    { name: privateValue, buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.731, reset_time: '2026-12-08T00:00:00Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
    ] }, { name: privateValue, buckets: [{ id: privateValue, window: privateValue, remaining_fraction: 2, reset_time: privateValue }] },
  ] } },
})

function subprocess(version: string, stdout: string) {
  const calls: SubprocessSpawnSpec[] = []
  const spawn = (spec: SubprocessSpawnSpec) => {
    calls.push(spec)
    const usage = spec.argv[1] === 'usage'
    return {
      done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true,
      stdout: Readable.from([Buffer.from(usage ? stdout : version)]), stderr: Readable.from([Buffer.from(privateValue.repeat(4096))]),
      get collected() { throw Error('Subscription output must not use the host collector.') },
    }
  }
  return { service: { spawn } as unknown as SubprocessRuntime, calls }
}

describe('Antigravity subscription quota', () => {
  beforeEach(() => vi.resetAllMocks())
  it('exposes only bounded bucket facts and represents unknown values separately from zero', () => {
    expect(parseSubscriptionQuota(report)).toEqual([
      { group: 'Gemini', window: 'weekly', remainingFraction: 0.731, resetAt: '2026-12-08T00:00:00.000Z' },
      { group: 'Gemini', window: '5h', remainingFraction: 1, resetAt: null },
      { group: 'Group 2', window: 'Window 1', remainingFraction: null, resetAt: null },
    ])
  })
  it('uses only version and quota commands, drops malformed output and never starts a prompt', async () => {
    const { service, calls } = subprocess('1.5.22', report)
    const result = await readSubscriptionQuota(service, executable, new AbortController().signal)
    expect(JSON.stringify(result)).not.toContain(privateValue)
    expect(calls.map(s => s.argv)).toEqual([[executable, '--version'], [executable, 'usage', '--json']])
    expect(calls.every(call => call.stdio.stdout === 'pipe' && call.stdio.stderr === 'pipe')).toBe(true)
    for (const version of ['1.5.19', 'unknown']) {
      const old = subprocess(version, report)
      await expect(readSubscriptionQuota(old.service, executable, new AbortController().signal)).rejects.toThrow('1.5.22')
      expect(old.calls.map(s => s.argv)).toEqual([[executable, '--version']])
    }
    for (const text of [privateValue, report.replace('"SUCCESS"', '"FAILED"'), report.replace('"usage"', '"other"')]) {
      expect(() => parseSubscriptionQuota(text)).toThrow('official agy')
    }
  })
  it('terminates an oversized report immediately even if the process never reports exit or closes stdout', async () => {
    const stream = new PassThrough()
    const terminate = vi.fn()
    const waitForExit = vi.fn(async () => true)
    const regular = subprocess('2.0.0', report)
    const spawn = vi.fn((spec: SubprocessSpawnSpec) => {
      if (spec.argv[1] === '--version') return regular.service.spawn(spec)
      stream.write(Buffer.alloc(32 * 1024))
      stream.write(Buffer.alloc(32 * 1024 + 1))
      return { stdout: stream, stderr: Readable.from([]), done: new Promise(() => {}), terminate, waitForExit }
    })
    await expect(readSubscriptionQuota({ spawn } as unknown as SubprocessRuntime, executable, new AbortController().signal))
      .rejects.toThrow('official agy')
    expect(terminate).toHaveBeenCalledOnce()
    expect(waitForExit).toHaveBeenCalledOnce()
    expect(stream.destroyed).toBe(true)
  })
  it('finishes cancellation with stalled stdout and an unresolved exit promise, without issuing a second command', async () => {
    const controller = new AbortController()
    const terminate = vi.fn()
    const waitForExit = vi.fn(async () => true)
    const spawn = vi.fn(() => ({
      terminate, waitForExit, stdout: new PassThrough(), stderr: new PassThrough(),
      done: new Promise(() => {}),
    }))
    const work = readSubscriptionQuota({ spawn } as unknown as SubprocessRuntime, executable, controller.signal)
    controller.abort()
    await expect(work).rejects.toMatchObject({ name: 'AbortError' })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledOnce()
    expect(waitForExit).toHaveBeenCalledOnce()
  })
  it('requires the owner and one-time approval before resolving the CLI or reading any data', async () => {
    let tool: ToolDefinition | undefined
    let principalKind = 'guest'
    let grant = 'rejected'
    const request = vi.fn(async () => grant)
    const { service, calls } = subprocess('1.5.22', report)
    const ctx = {
      get invocation() { return { peer: { principal: { kind: principalKind } } } },
      tools: { register(t: ToolDefinition) { tool = t } }, effect(f: () => Generator) { [...f()] },
      subprocess: service, get: () => ({ request }),
    } as unknown as Context
    mountUsageTool(ctx, { singleUser: true, executable, standaloneTool: true })
    const exec = { agent: { id: 'owner', session: { header: {}, deriveMessages: () => [] } },
      callId: 'id', signal: new AbortController().signal } as unknown as ToolRunContext
    await expect(tool!.execute({}, exec)).rejects.toThrow('owner')
    expect(request).not.toHaveBeenCalled()
    principalKind = 'owner'
    await expect(tool!.execute({}, exec)).rejects.toThrow('approval')
    expect(resolveAgyExecutable).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)
    grant = 'allowed-once'
    vi.mocked(resolveAgyExecutable).mockResolvedValue(executable)
    await expect(tool!.execute({}, exec)).resolves.toEqual({ buckets: parseSubscriptionQuota(report) })
    expect(request).toHaveBeenCalledTimes(2)
  })
})
