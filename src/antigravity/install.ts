import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createWriteStream, existsSync } from 'node:fs'
import { access, chmod, link, mkdir, mkdtemp, open, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { resolveHttpsProxy } from '../runtime/proxy-env.js'
import { createLiveProxiedFetch } from '../runtime/proxied-fetch.js'

const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/'
const ARTIFACT_ORIGIN = 'https://storage.googleapis.com'
const ARTIFACT_LIMIT = 512 * 1024 * 1024
const EXECUTABLE_LIMIT = 1024 * 1024 * 1024
class InstallError extends Error {}

export interface AgyInstallOptions {
  platform: NodeJS.Platform
  arch: string
  musl: boolean
  installDir: string
  systemDirs: readonly string[]
  fetch: typeof fetch
}

function hasCode(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function nativeExecutable(file: string, platform: NodeJS.Platform): Promise<string | undefined> {
  let path: string
  try { path = await realpath(file) } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined
    throw error
  }
  if (!(await stat(path)).isFile()) throw new InstallError('The agy path must identify a native executable file.')
  await access(path, platform === 'win32' ? constants.R_OK : constants.X_OK)
  const fd = await open(path, 'r')
  const header = Buffer.alloc(4)
  try { await fd.read(header, 0, header.length, 0) } finally { await fd.close() }
  const magic = header.readUInt32BE()
  const native = platform === 'win32' ? header.readUInt16BE() === 0x4d5a
    : platform === 'linux' ? magic === 0x7f454c46
    : [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)
  if (!native) throw new InstallError('The agy path must identify the original native CLI, not a script or archive.')
  return path
}

async function* download(fetchImpl: typeof fetch, url: string, limit: number, signal: AbortSignal) {
  const response = await fetchImpl(url, {
    redirect: 'error', credentials: 'omit', signal, headers: { 'accept-encoding': 'identity' },
  })
  if (!response.ok || !response.body || response.redirected || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new InstallError('Google CLI download failed or exceeded the download limit.')
  }
  const reader = response.body.getReader()
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new InstallError('Google CLI download exceeded the download limit.')
      yield value
    }
  } finally {
    // Also close the HTTPS response when a disk write or checksum stage fails.
    try { await reader.cancel() } finally { reader.releaseLock() }
  }
}

async function getManifest(options: AgyInstallOptions, signal: AbortSignal) {
  const { platform, arch, musl } = options
  const os = platform === 'win32' ? 'windows' : platform
  if (!['windows', 'linux', 'darwin'].includes(os) || !['x64', 'arm64'].includes(arch)) {
    throw new InstallError('Google CLI automatic installation supports Windows, macOS and Linux on x64 or arm64.')
  }
  const key = os + '_' + (arch === 'x64' ? 'amd64' : 'arm64') + (os === 'linux' && musl ? '_musl' : '')
  const parts: Uint8Array[] = []
  for await (const chunk of download(options.fetch, MANIFESTS + key + '.json', 64 * 1024, signal)) parts.push(chunk)
  let value: { version?: unknown; sha512?: unknown; url?: unknown }, url: URL
  try {
    value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (typeof value.url !== 'string') throw new Error()
    url = new URL(value.url)
  } catch { throw new InstallError('Invalid official Google CLI release manifest.') }
  if (typeof value.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(value.version)
      || typeof value.sha512 !== 'string' || !/^[a-f\d]{128}$/i.test(value.sha512)
      || url.origin !== ARTIFACT_ORIGIN || url.username || url.password || url.search || url.hash
      || !/^\/antigravity-public\/antigravity-cli\/[\w.-]+\/[\w-]+\/[\w.-]+$/.test(url.pathname)
      || !url.pathname.endsWith(platform === 'win32' ? '.exe' : '.tar.gz')) {
    throw new InstallError('Invalid official Google CLI release manifest.')
  }
  return { url: url.href, sha512: value.sha512.toLowerCase() }
}

async function extractBinary(archive: string, binary: string, signal: AbortSignal) {
  // Match Google's POSIX installer: tar emits only the named member on stdout.
  // It never extracts a path, symlink or mode from the archive into the filesystem.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  const child = spawn(tar, ['-xOzf', archive, 'antigravity'], {
    stdio: ['ignore', 'pipe', 'ignore'], cwd: dirname(archive), windowsHide: true, signal,
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  })
  const exited = new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(new InstallError('Could not extract the official agy executable.')))
  })
  let size = 0
  const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
    size += chunk.length
    if (size > EXECUTABLE_LIMIT) done(new InstallError('The unpacked agy executable is too large.'))
    else done(null, chunk)
  } })
  const copied = pipeline(child.stdout, limit, createWriteStream(binary, { flags: 'wx', mode: 0o600 }), { signal })
  try { await Promise.all([exited, copied]) } catch (error) {
    child.kill()
    await Promise.allSettled([exited, copied])
    throw error
  }
}

/** Exposed for offline verification with isolated directories and release fixtures. */
export function createAgyResolver(options: AgyInstallOptions) {
  return async (configured: string, caller: AbortSignal): Promise<string> => {
    caller.throwIfAborted()
    if (configured) {
      if (!isAbsolute(configured) || /[\u0000-\u001f]/.test(configured)) throw new InstallError('Configure an absolute path to the official agy executable.')
      try {
        const path = await nativeExecutable(configured, options.platform)
        if (path) return path
      } catch (error) { if (error instanceof InstallError) throw error }
      throw new InstallError('The configured agy executable is missing or inaccessible.')
    }
    const name = options.platform === 'win32' ? 'agy.exe' : 'agy'
    if (!isAbsolute(options.installDir)) throw new InstallError('Could not determine the official agy installation directory.')
    const target = join(options.installDir, name)
    let stage: string | undefined
    // Provides a wall-clock bound even on a reachable but stalled download.
    const signal = AbortSignal.any([caller, AbortSignal.timeout(10 * 60_000)])
    try {
      for (const dir of [options.installDir, ...options.systemDirs]) {
        const existing = await nativeExecutable(join(dir, name), options.platform)
        if (existing) return existing
      }
      const manifest = await getManifest(options, signal)
      await mkdir(options.installDir, { recursive: true, mode: 0o755 })
      stage = await mkdtemp(join(options.installDir, '.agy-install-'))
      const artifact = join(stage, 'release')
      const binary = options.platform === 'win32' ? artifact : join(stage, 'agy')
      const sha512 = createHash('sha512')
      const chunks = download(options.fetch, manifest.url, ARTIFACT_LIMIT, signal)
      const digest = new Transform({ transform(chunk: Buffer, _encoding, done) { sha512.update(chunk); done(null, chunk) } })
      await pipeline(chunks, digest, createWriteStream(artifact, { flags: 'wx', mode: 0o600 }), { signal })
      if (sha512.digest('hex') !== manifest.sha512) throw new InstallError('Google CLI SHA-512 verification failed.')
      if (binary !== artifact) await extractBinary(artifact, binary, signal)
      await chmod(binary, 0o755)
      await nativeExecutable(binary, options.platform)
      signal.throwIfAborted()
      // link() publishes the verified inode atomically and cannot overwrite an existing installation.
      try { await link(binary, target) } catch (error) { if (!hasCode(error, 'EEXIST')) throw error }
      const installed = await nativeExecutable(target, options.platform)
      if (!installed) throw new InstallError('Google CLI installation did not finish.')
      return installed
    } catch (error) {
      if (signal.aborted) throw new InstallError('Google CLI installation was cancelled or timed out.')
      if (error instanceof InstallError) throw error
      throw new InstallError('Could not locate or install the official agy CLI. Check connectivity and installation directory permissions.')
    } finally {
      if (stage) {
        // Only unlink the two files we created; never recurse into a directory.
        for (const file of ['release', 'agy']) {
          try { await unlink(join(stage, file)) } catch (error) { if (!hasCode(error, 'ENOENT')) throw new InstallError('Could not clean up the Google CLI installation files.') }
        }
        try { await rmdir(stage) } catch { throw new InstallError('Could not clean up the Google CLI installation directory.') }
      }
    }
  }
}

export async function resolveAgyExecutable(configured: string, signal: AbortSignal): Promise<string> {
  const win = process.platform === 'win32'
  const installDir = win
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin')
    : join(homedir(), '.local', 'bin')
  const fetchImpl = createLiveProxiedFetch(() => resolveHttpsProxy(undefined))
  try {
    return await createAgyResolver({
      platform: process.platform, arch: process.arch, installDir,
      // Probe libc only when the CLI is absent and a release manifest is needed.
      get musl() {
        const loader = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
        return process.platform === 'linux' && (existsSync('/lib/libc.musl-' + loader + '.so.1') || existsSync('/lib/ld-musl-' + loader + '.so.1'))
      },
      systemDirs: win ? [] : ['/usr/local/bin', '/usr/bin', ...(process.platform === 'darwin' ? ['/opt/homebrew/bin'] : [])],
      fetch: fetchImpl,
    })(configured, signal)
  } finally { await fetchImpl.close() }
}
