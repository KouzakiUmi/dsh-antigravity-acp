import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { createTools } from '../src/colab/index.js'
import type { CliRequest, CliResult } from '../src/colab/runner.js'

const EMPTY = '[colab] No active sessions found on server.'
const LAB = '[lab] m-abc | Hardware: CPU | Shape: Standard | Variant: DEFAULT'
const ORPHAN = '[?] m-unmapped | Hardware: L4 | Shape: High-RAM | Variant: GPU'
const changed = '[lab] m-replacement | Hardware: T4 | Shape: Standard | Variant: GPU'
const exec = { agent: { session: { header: {} } }, callId: 'colab-test', signal: new AbortController().signal } as ToolRunContext
function setup(outputs: (string | CliResult | Error)[], session = 'lab') {
  const request = vi.fn(async () => 'allowed-once' as const)
  const runner = vi.fn(async (call: CliRequest) => {
    if (call.args[1] === 'version') return { stdout: 'Version: 0.8.0', truncated: false }
    const out = outputs.shift()
    if (out === undefined || out instanceof Error) throw out ?? new Error('Unexpected CLI invocation')
    return typeof out === 'string' ? { stdout: out, truncated: false } : out
  })
  const tools = createTools({ executable: join(tmpdir(), 'colab'), session }, { runner, attachments: () => undefined, approval: () => ({ request }) })
  const lookup = (name: string) => tools.additional.find(t => t.name === 'colab_' + name)!
  return { runner, request, lookup, invoke(name: string, args: object) { return lookup(name).execute(args, exec) } }
}

describe('named Colab sessions', () => {
  it('declares DSH schemas, lists safe metadata before choosing a configured runtime and strips endpoint IDs', async () => {
    const f = setup([`[colab] Pruned 2 stale local session(s).\n${LAB}\n${ORPHAN}`], '')
    for (const name of ['sessions', 'status', 'runtime']) {
      assertSupportedJsonSchema(f.lookup(name).parameters)
      assertSupportedJsonSchema(f.lookup(name).output.schema)
    }
    expect(await f.invoke('sessions', {})).toEqual({ sessions: [{ name: 'lab', hardware: 'CPU', shape: 'Standard', variant: 'DEFAULT' }], unnamedAssignments: 1 })
    await expect(f.invoke('status', {})).rejects.toThrow('Set a valid named session')
    expect(f.request).not.toHaveBeenCalled()
  })

  it('reads named CLI activity without emitting paths, raw busy reasons, history or endpoints', async () => {
    const f = setup([`${LAB} | Status: BUSY (secret.py)\n  Last Execution: /private/a.ipynb | Cell: 3 at 12:14`,
      `${LAB} | Status: IDLE`, "[colab] Session 'lab' not found."])
    const result = await f.invoke('status', {})
    expect(result).toEqual({ state: 'busy', runtime: { name: 'lab', hardware: 'CPU', shape: 'Standard', variant: 'DEFAULT' } })
    expect(await f.invoke('status', {})).toMatchObject({ state: 'idle' })
    expect(await f.invoke('status', {})).toEqual({ state: 'not-listed', runtime: null })
    expect(f.runner.mock.calls[1]?.[0].args).toEqual(['--auth=adc', 'status', '--session=lab'])
  })

  it('refuses unrelated names, truncated or ambiguous reports without starting a change', async () => {
    const f = setup([{ stdout: EMPTY, truncated: true }, `${LAB}\n${changed}`, '[colab] Unrecognized'])
    for (let i = 0; i < 3; i++) await expect(f.invoke('runtime', { action: 'create' })).rejects.toThrow(/report/)
    expect(f.runner.mock.calls.every(([{ args }]) => args[1] === 'version' || args[1] === 'sessions')).toBe(true)
    await expect(f.invoke('runtime', { action: 'stop', session: 'another' })).rejects.toThrow()
    await expect(f.invoke('runtime', { action: 'restart-kernel', highMemory: false })).rejects.toThrow()
    await expect(f.invoke('runtime', { action: 'create', accelerator: 'L4', highMemory: true })).rejects.toThrow()
    expect(f.request).toHaveBeenCalledTimes(3)
  })

  it('requires one-time approval before inspecting the session or consuming resources', async () => {
    const f = setup([])
    f.request.mockImplementationOnce(async () => { throw new Error('declined') })
    await expect(f.invoke('runtime', { action: 'create', accelerator: 'A100' })).rejects.toThrow('declined')
    expect(f.runner).not.toHaveBeenCalled()
    expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'colab_runtime', reason: expect.stringMatching(/lab.*A100.*Compute Units/) }))
  })

  it('does not reallocate an existing name and verifies newly allocated hardware from discovery', async () => {
    const f = setup([LAB, EMPTY, '[colab] Session READY.', changed])
    expect(await f.invoke('runtime', { action: 'create', accelerator: 'A100' })).toMatchObject({ outcome: 'already-present', runtime: { hardware: 'CPU' } })
    expect(await f.invoke('runtime', { action: 'create', accelerator: 'T4' })).toMatchObject({ outcome: 'created', runtime: { hardware: 'T4' } })
    expect(f.runner.mock.calls.filter(([call]) => call.args[1] === 'new').map(([call]) => call.args))
      .toEqual([['--auth=adc', 'new', '--session=lab', '--gpu=T4']])
  })

  it('blocks a second allocation after an uncertain result including an untracked remote VM', async () => {
    const f = setup([EMPTY, new Error('private upstream error'), ORPHAN, LAB])
    await expect(f.invoke('runtime', { action: 'create' })).rejects.toThrow('outcome is unconfirmed')
    await expect(f.invoke('runtime', { action: 'create' })).rejects.toThrow('previous Colab allocation')
    expect(await f.invoke('runtime', { action: 'create' })).toMatchObject({ outcome: 'already-present' })
    expect(f.runner.mock.calls.filter(([call]) => call.args[1] === 'new')).toHaveLength(1)
  })

  it('does not stop unnamed assignments and verifies the target assignment disappeared after stopping', async () => {
    const f = setup([ORPHAN, LAB, '[colab] Session terminated.', ORPHAN, LAB, '[colab] Session terminated.', LAB.replace('[lab]', '[?]')])
    expect(await f.invoke('runtime', { action: 'stop' })).toEqual({ outcome: 'not-listed', runtime: null })
    expect(await f.invoke('runtime', { action: 'stop' })).toEqual({ outcome: 'stopped', runtime: null })
    await expect(f.invoke('runtime', { action: 'stop' })).rejects.toThrow('outcome is unconfirmed')
    expect(f.runner.mock.calls.filter(([call]) => call.args[1] === 'stop').map(([call]) => call.args))
      .toEqual(Array.from({ length: 2 }, () => ['--auth=adc', 'stop', '--session=lab']))
  })

  it('only confirms kernel restart if the named assignment remains bound to the same VM', async () => {
    const f = setup([LAB, '', LAB, LAB, '', changed])
    expect(await f.invoke('runtime', { action: 'restart-kernel' })).toMatchObject({ outcome: 'kernel-restarted' })
    await expect(f.invoke('runtime', { action: 'restart-kernel' })).rejects.toThrow('outcome is unconfirmed')
    expect(f.runner.mock.calls.filter(([call]) => call.args[1] === 'restart-kernel')).toHaveLength(2)
  })
})
