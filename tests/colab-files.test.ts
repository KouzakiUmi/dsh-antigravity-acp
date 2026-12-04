import { createHash } from 'node:crypto'
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileAttachmentRef, SaveFileStreamAttachment } from '@deepseek-ai/dsh-attachment'
import { assertSupportedJsonSchema, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTools } from '../src/colab/index.js'
import { ARTIFACT_LIMIT } from '../src/colab/notebook.js'
import { ColabRunError, type CliRequest } from '../src/colab/runner.js'

const executable = join(tmpdir(), 'colab')
const payload = Buffer.from([0, 128, 255, 13, 10, 34])
const ok = { truncated: false, stdout: '' }
let workspace: string
beforeEach(async () => { workspace = await mkdtemp(join(tmpdir(), 'dsh-colab-files-')) })
afterEach(async () => { await rm(workspace, { recursive: true, force: true }) })

function setup(handler: (req: CliRequest) => Promise<typeof ok> = async () => ok, signal = new AbortController().signal) {
  const approval = vi.fn(async (): Promise<'allowed-once' | 'rejected'> => 'allowed-once')
  const runner = vi.fn(async (req: CliRequest) => req.args[1] === 'version' ? { ...ok, stdout: 'Version: 0.8.0' } : handler(req))
  const save = vi.fn(async ({ data, name }: SaveFileStreamAttachment) => {
    const bufs = []
    for await (const chunk of data) bufs.push(Buffer.from(chunk))
    expect(Buffer.concat(bufs)).toEqual(payload)
    return { attachmentId: 'file-id', bytes: payload.length, name: name! } as FileAttachmentRef
  })
  const suite = createTools({ executable, session: 'lab' }, { runner, approval: () => ({ request: approval }), attachments: () => ({ saveFileStream: save }) })
  const exec = { signal, agent: { session: { header: { cwd: workspace } } } } as unknown as ToolRunContext
  function call(name: string, args: Record<string, unknown>) {
    return suite.additional.find(tool => tool.name === name)!.execute(args, exec)
  }
  return { call, suite, runner, approval, save }
}

function snapshotReply(req: CliRequest, size = payload.length, data = payload) {
  const tag = req.stdin?.match(/__DSH_COLAB_FILE_[a-f0-9]{32}/)?.[0]
  expect(tag).toBeTruthy()
  return { ...ok, stdout: tag + ' ' + size + ' ' + createHash('sha256').update(data).digest('hex') + '\n' }
}

describe('Colab file tools', () => {
  it('uses canonical DSH schemas and approves paths before reading or running the CLI', async () => {
    const f = setup()
    for (const tool of f.suite.additional.filter(item => ['colab_download', 'colab_upload', 'colab_list_files'].includes(item.name))) {
      assertSupportedJsonSchema(tool.parameters)
      assertSupportedJsonSchema(tool.output.schema)
    }
    f.approval.mockResolvedValue('rejected')
    await expect(f.call('colab_upload', { workspacePath: 'missing.csv', remotePath: 'data.csv' })).rejects.toThrow(/one-time/)
    await expect(f.call('colab_download', { remotePath: 'empty.data' })).rejects.toThrow(/one-time/)
    await expect(f.call('colab_list_files', {})).rejects.toThrow(/one-time/)
    expect(f.runner).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
    expect(f.approval.mock.calls[0]).toEqual([expect.objectContaining({ toolName: 'colab_upload', reason: expect.stringMatching(/missing.csv.*\/content\/data.csv.*overwritten/) })])
  })

  it('uploads only the named stable workspace bytes using fixed positional CLI arguments', async () => {
    await writeFile(join(workspace, 'train.csv'), payload)
    const f = setup(async req => {
      expect(req.args).toEqual(['--auth=adc', 'upload', '--session=lab', '--', 'upload.bin', '/content/training/训练 数据.csv'])
      expect(await readFile(join(req.cwd, 'upload.bin'))).toEqual(payload)
      return { ...ok, stdout: 'https://runtime.invalid/?token=secret' }
    })
    expect(await f.call('colab_upload', { workspacePath: 'train.csv', remotePath: 'training/训练 数据.csv' }))
      .toEqual({ remotePath: '/content/training/训练 数据.csv', bytes: payload.length })
    await expect(readFile(join(f.runner.mock.calls[0]![0].cwd, 'upload.bin'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects traversal, flags, hard links and oversized inputs', async () => {
    const f = setup()
    for (const args of [{ workspacePath: '../outside', remotePath: 'good' }, { workspacePath: 'src', remotePath: '../escape' },
      { workspacePath: 'src', remotePath: '/etc/passwd' }, { workspacePath: 'src', remotePath: 'good', session: 'other' }]) {
      await expect(f.call('colab_upload', args)).rejects.toThrow()
    }
    expect(f.approval).not.toHaveBeenCalled()
    await writeFile(join(workspace, 'a'), 'abc')
    await link(join(workspace, 'a'), join(workspace, 'b'))
    await writeFile(join(workspace, 'oversize'), Buffer.alloc(ARTIFACT_LIMIT + 1))
    for (const path of ['b', 'oversize']) {
      await expect(f.call('colab_upload', { workspacePath: path, remotePath: 'out' })).rejects.toThrow('8 MiB')
    }
    expect(f.runner.mock.calls.every(([r]) => r.args[1] === 'version')).toBe(true)
  })

  it('displays directory records and suppresses diagnostics, URLs, secrets and excess entries', async () => {
    const f = setup(async req => {
      expect(req.args).toEqual(['--auth=adc', 'ls', '--session=lab', '--', '/content'])
      return { ...ok, stdout: ['目录/', 'file.csv', '[colab] session info', 'https://private.invalid/?token=hidden',
        'Bearer hidden', ...Array.from({ length: 260 }, (_, i) => `item-${i}`)].join('\n') }
    })
    const result = await f.call('colab_list_files', {}) as { entries: { name: string; directory: boolean }[]; truncated: boolean }
    expect(result.entries.slice(0, 2)).toEqual([{ name: '目录', directory: true }, { name: 'file.csv', directory: false }])
    expect(result.entries).toHaveLength(256)
    expect(result.truncated).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/hidden|session info/)
  })

  it('snapshots the requested file and removes only that snapshot after verified binary attachment delivery', async () => {
    let snapshot = ''
    const f = setup(async req => {
      switch (req.args[1]) {
        case 'exec': {
          expect(req.args).toEqual(['--auth=adc', 'exec', '--session=lab', '--timeout=60'])
          expect(req.stdin).toContain(Buffer.from('/content/训练.png').toString('base64'))
          expect(req.stdin).not.toContain('训练')
          snapshot = req.stdin!.match(/\/content\/\.dsh-transfer-[a-f0-9]{32}\.b64/)![0]
          return snapshotReply(req)
        }
        case 'download':
          expect(req.args).toEqual(['--auth=adc', 'download', '--session=lab', '--', snapshot, 'download.b64'])
          await writeFile(join(req.cwd, 'download.b64'), payload.toString('base64'))
          break
        case 'rm':
          expect(req.args).toEqual(['--auth=adc', 'rm', '--session=lab', '--', snapshot])
          break
        default: throw Error('Unexpected Colab command')
      }
      return ok
    })
    expect(await f.call('colab_download', { remotePath: '训练.png' })).toEqual({ attachmentId: 'file-id', bytes: payload.length, name: '训练.png' })
    expect(f.runner.mock.calls.map(([r]) => r.args[1])).toEqual(['version', 'exec', 'download', 'rm'])
  })

  it('rejects oversize and corrupt snapshots without committing attachments', async () => {
    const oversized = setup(async req => snapshotReply(req, ARTIFACT_LIMIT + 1))
    await expect(oversized.call('colab_download', { remotePath: '/content/big.bin' })).rejects.toThrow('8 MiB')
    expect(oversized.runner.mock.calls.map(([r]) => r.args[1])).toEqual(['version', 'exec'])
    const corrupt = setup(async req => {
      if (req.args[1] === 'exec') return snapshotReply(req)
      if (req.args[1] === 'download') await writeFile(join(req.cwd, 'download.b64'), Buffer.alloc(payload.length).toString('base64'))
      return ok
    })
    await expect(corrupt.call('colab_download', { remotePath: 'result' })).rejects.toThrow('integrity')
    expect(corrupt.runner.mock.calls.at(-1)![0].args[1]).toBe('rm')
    expect(corrupt.save).not.toHaveBeenCalled()
  })

  it('does not race download cleanup or retry when the original process exit is unknown', async () => {
    const f = setup(async req => {
      if (req.args[1] === 'exec') return snapshotReply(req)
      throw new ColabRunError('unconfirmed', true)
    })
    try {
      await expect(f.call('colab_download', { remotePath: 'result.bin' })).rejects.toThrow('unconfirmed')
      expect(f.runner.mock.calls.map(([r]) => r.args[1])).toEqual(['version', 'exec', 'download'])
      await expect(f.call('colab_list_files', {})).rejects.toThrow('exit was not confirmed')
    } finally { await rm(f.runner.mock.calls[0]![0].cwd, { recursive: true, force: true }) }
  })

  it('cancels before upload dispatch and reports an uncertain write if cancellation reaches a running upload', async () => {
    await writeFile(join(workspace, 'data.txt'), 'sample')
    const before = new AbortController()
    const skipped = setup(undefined, before.signal)
    skipped.approval.mockImplementationOnce(async () => { before.abort(); return 'allowed-once' })
    await expect(skipped.call('colab_upload', { workspacePath: 'data.txt', remotePath: 'data.txt' })).rejects.toThrow(/approval/)
    expect(skipped.runner).not.toHaveBeenCalled()
    const during = new AbortController()
    const started = setup(async () => { during.abort(); return ok }, during.signal)
    await expect(started.call('colab_upload', { workspacePath: 'data.txt', remotePath: 'data.txt' })).rejects.toThrow('may have been written')
    expect(started.runner.mock.calls.map(([r]) => r.args[1])).toEqual(['version', 'upload'])
  })

  it('uses a separate bounded signal for cleanup after a cancelled download', async () => {
    const during = new AbortController()
    const f = setup(async req => {
      if (req.args[1] === 'exec') return snapshotReply(req)
      if (req.args[1] === 'download') { during.abort(); throw new ColabRunError('locally cancelled') }
      expect(req.args[1]).toBe('rm')
      expect(req.signal.aborted).toBe(false)
      return ok
    }, during.signal)
    await expect(f.call('colab_download', { remotePath: 'finite.bin' })).rejects.toThrow('cancelled')
    expect(f.runner.mock.calls.map(([r]) => r.args[1])).toEqual(['version', 'exec', 'download', 'rm'])
    expect(f.save).not.toHaveBeenCalled()
  })
})
