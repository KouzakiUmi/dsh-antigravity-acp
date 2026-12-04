import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { delimiter, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { createCliRunner, findColabCli } from '../src/colab/runner.js'

describe('Colab CLI discovery on the host PATH', () => {
  const binary = process.platform === 'win32' ? 'colab.exe' : 'colab'
  let dir: string
  beforeEach(async () => {
    // Keeping the fixture on the checkout volume makes relative() a genuine relative PATH entry on Windows too.
    dir = await mkdtemp(join(await realpath(process.cwd()), '.colab-path-test-'))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })

  async function launcher(folder: string) {
    const bin = join(dir, folder)
    await mkdir(bin)
    const exe = join(bin, binary)
    await writeFile(exe, 'offline fixture', { mode: 0o755 })
    return { bin, exe: await realpath(exe) }
  }

  it('skips empty and relative PATH entries even if the relative directory contains a launcher', async () => {
    const untrusted = await launcher('relative')
    const relativeDir = relative(process.cwd(), untrusted.bin)
    const relativeOnly = ['', '.', relativeDir, ''].join(delimiter)
    await expect(findColabCli(relativeOnly)).rejects.toThrow('not found')
    const trusted = await launcher('absolute with spaces')
    const trustedEntry = process.platform === 'win32' ? '"' + trusted.bin + '"' : trusted.bin
    await expect(findColabCli([relativeOnly, trustedEntry].join(delimiter))).resolves.toBe(trusted.exe)
  })

  it('skips nonfiles, resolves the first working absolute entry and passes the native path to DSH', async () => {
    const invalid = join(dir, 'not-a-file')
    await mkdir(join(invalid, binary), { recursive: true })
    const first = await launcher('first')
    const second = await launcher('second')
    vi.stubEnv('PATH', [invalid, first.bin, second.bin].join(delimiter))
    const spawn = vi.fn((_spec: SubprocessSpawnSpec) => ({ done: Promise.resolve({ exitCode: 0, signal: null }),
      waitForExit: async () => true, terminate() {}, collected: {}, stdin: undefined, stdout: undefined, stderr: undefined, control: undefined }))
    const run = createCliRunner({ spawn })
    const request = { executable: '', cwd: dir, args: ['--auth=adc', 'version'], budgetMs: 1_000, signal: new AbortController().signal }
    await run(request)
    expect(spawn.mock.calls[0]?.[0].argv).toEqual([first.exe, ...request.args])

    vi.stubEnv('PATH', '')
    await run({ ...request, executable: second.exe })
    expect(spawn.mock.calls[1]?.[0].argv).toEqual([second.exe, ...request.args])
    await expect(run({ ...request, executable: relative(process.cwd(), second.exe) })).rejects.toThrow('absolute path')
    expect(spawn).toHaveBeenCalledTimes(2)
  })
})
