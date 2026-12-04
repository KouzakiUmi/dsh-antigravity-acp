import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { createAgyResolver, type AgyInstallOptions } from '../src/antigravity/install.js'

const windowsExe = Buffer.from('MZ\0\0test-native-binary')
const linuxExe = Buffer.from('\u007fELF-test-native-binary')
const root = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/'
const winUrl = root + 'windows-x64/cli_windows_x64.exe'
const linuxUrl = root + 'linux-x64-musl/cli_linux_x64_musl.tar.gz'
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const signal = () => new AbortController().signal
const hash = (data: Buffer) => createHash('sha512').update(data).digest('hex')
const binaryResponse = (data: Buffer) => new Response(Uint8Array.from(data))

async function setup(fetcher: typeof fetch, overrides: Partial<AgyInstallOptions> = {}) {
  const installDir = await mkdtemp(join(tmpdir(), 'agy-install-test-'))
  dirs.push(installDir)
  const options = { platform: 'win32' as const, arch: 'x64', musl: false, systemDirs: [], installDir, fetch: fetcher, ...overrides }
  return { installDir, options, resolve: createAgyResolver(options) }
}

function releaseFetch(bytes: Buffer, url: string) {
  return vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBe('omit')
    return String(input) === url ? binaryResponse(bytes) : Response.json({ version: '1.5.24', sha512: hash(bytes), url })
  })
}

function gzipTar(filename: string, content: Buffer) {
  const header = Buffer.alloc(512)
  header.write(filename)
  header.write('0000755\0', 100)
  header.write('0000000\0', 108)
  header.write('0000000\0', 116)
  header.write(content.length.toString(8).padStart(11, '0') + '\0', 124)
  header.write('00000000000\0', 136)
  header.fill(32, 148, 156)
  header.write('0', 156)
  header.write('ustar\0', 257)
  header.write('00', 263)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  return gzipSync(Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512 + 1024)]))
}

it('installs a verified Windows artifact exactly once and preserves existing installations', async () => {
  const fetcher = releaseFetch(windowsExe, winUrl)
  const { resolve, installDir } = await setup(fetcher)
  const installed = await resolve('', signal())
  expect(await readFile(installed)).toEqual(windowsExe)
  expect(await readdir(installDir)).toEqual(['agy.exe'])
  expect(String(fetcher.mock.calls[0]![0])).toMatch(/\/manifests\/windows_amd64\.json$/)
  expect(await resolve('', signal())).toBe(installed)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('honors an explicit executable and never fetches for a missing explicit path or shell wrapper', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const { resolve, installDir } = await setup(fetcher)
  const file = join(installDir, 'official-tool.exe')
  await expect(resolve(file, signal())).rejects.toThrow(/missing/)
  await expect(resolve('agy', signal())).rejects.toThrow(/absolute/)
  await writeFile(file, 'echo hello')
  await expect(resolve(file, signal())).rejects.toThrow(/native CLI/)
  await writeFile(file, windowsExe)
  expect(await resolve(file, signal())).toBe(await realpath(file))
  expect(fetcher).not.toHaveBeenCalled()
})

it('retains only the verified named archive member and selects the correct Linux musl manifest', async () => {
  const tar = gzipTar('antigravity', linuxExe)
  const fetcher = releaseFetch(tar, linuxUrl)
  const { resolve, installDir } = await setup(fetcher, { platform: 'linux', musl: true })
  expect(await readFile(await resolve('', signal()))).toEqual(linuxExe)
  expect(String(fetcher.mock.calls[0]![0])).toMatch(/\/manifests\/linux_amd64_musl\.json$/)
  expect(await readdir(installDir)).toEqual(['agy'])
})

it('finds an installed system executable before downloading', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const { installDir: bin } = await setup(fetcher)
  const file = join(bin, 'agy')
  await writeFile(file, linuxExe)
  await chmod(file, 0o755)
  const { resolve } = await setup(fetcher, { platform: 'linux', systemDirs: [bin] })
  expect(await resolve('', signal())).toBe(await realpath(file))
  expect(fetcher).not.toHaveBeenCalled()
})

it.each(['digest', 'origin', 'size', 'archive', 'no-member'])('cleans partial files after a %s failure', async (kind) => {
  const archive = kind === 'archive' || kind === 'no-member'
  const url = archive ? linuxUrl : winUrl
  const bytes = kind === 'no-member' ? gzipTar('something-else', linuxExe) : windowsExe
  const fetcher = vi.fn<typeof fetch>(async input => {
    if (String(input) === url) return kind === 'size'
      ? new Response('x', { headers: { 'content-length': String(1024 ** 3) } }) : binaryResponse(bytes)
    return Response.json({ version: '1.5.24', sha512: kind === 'digest' ? '0'.repeat(128) : hash(bytes),
      url: kind === 'origin' ? 'https://example.com/mirror.exe' : url })
  })
  const { resolve, installDir } = await setup(fetcher, { platform: archive ? 'linux' : 'win32' })
  await expect(resolve('', signal())).rejects.toThrow()
  expect(await readdir(installDir)).toEqual([])
  if (kind === 'origin') expect(fetcher).toHaveBeenCalledTimes(1)
})

it('preserves a concurrently published binary and removes its own staged files', async () => {
  let target = ''
  const other = Buffer.from('MZ\0\0other native binary')
  const upstream = releaseFetch(windowsExe, winUrl)
  const { resolve, installDir } = await setup(async (input, init) => {
    if (String(input) === winUrl) await writeFile(target, other, { flag: 'wx' })
    return upstream(input, init)
  })
  target = join(installDir, 'agy.exe')
  expect(await readFile(await resolve('', signal()))).toEqual(other)
  expect(await readdir(installDir)).toEqual(['agy.exe'])
})

it('does not publish or leave partial data after interruption', async () => {
  const stop = new AbortController()
  const fetcher = releaseFetch(windowsExe, winUrl)
  const { resolve, installDir } = await setup(async (input, init) => {
    const result = await fetcher(input, init)
    if (String(input) === winUrl) stop.abort()
    return result
  })
  await expect(resolve('', stop.signal)).rejects.toThrow(/cancelled/)
  expect(await readdir(installDir)).toEqual([])
})
