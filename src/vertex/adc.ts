import { createSign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, posix, win32 } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { llmError } from '../runtime/llm-error.js'
import { buildProxyEnv } from '../runtime/proxy-env.js'
import type { ResolvedProxy } from '../runtime/proxy-env.js'
import type { VertexAuthMode } from '../settings.js'

const ADC_ARGS = ['auth', 'application-default', 'print-access-token'] as const
const ADC_TIMEOUT_MS = 25_000
const TOKEN_URI = 'https://oauth2.googleapis.com/token'
const TOKEN_SCOPE = 'https://www.googleapis.com/auth/cloud-platform'
type ProcessPort = Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>

interface AdcEnvironment {
  platform: string
  home: string
  env: NodeJS.ProcessEnv
  /** 显式配置的服务账号密钥文件路径，优先于 ADC 查找链。 */
  serviceAccountKey?: string
  mode?: VertexAuthMode
}

export type VertexCredentialSource = 'service-account' | 'environment' | 'adc-file' | 'gcloud'
export interface VertexAuthStatus {
  mode: VertexAuthMode
  source: VertexCredentialSource
  project: string
  location: string
  state: 'selected' | 'verified' | 'error'
  message?: string
}

interface AdcFetch {
  fetch?: typeof fetch
  onSource?(source: VertexCredentialSource): void
}

/**
 * Resolve an already-configured ADC access token in memory; never print/copy
 * subprocess output. A credentials file Google's own libraries would read is
 * exchanged in process (authorized_user or service_account); gcloud's CLI is
 * the fallback for the default ADC chain and supported delegated credential types.
 */
export async function readVertexAccessToken(
  subprocess: ProcessPort,
  signal: AbortSignal,
  proxy?: ResolvedProxy,
  host: AdcEnvironment = { platform: process.platform, home: homedir(), env: process.env },
  deps: AdcFetch = {},
): Promise<string> {
  const deadline = AbortSignal.timeout(ADC_TIMEOUT_MS)
  const runSignal = AbortSignal.any([signal, deadline])
  try {
    runSignal.throwIfAborted()
    const { source, path } = credentialSelection(host)
    if ((source === 'setting' || source === 'env') && path === undefined) throw new UnusableKeyError(source)
    if (path !== undefined) {
      const result = await tokenFromFile(path, runSignal, deps, source === 'setting')
      runSignal.throwIfAborted()
      if (result.token !== undefined) {
        deps.onSource?.(SOURCE_LABEL[source])
        return result.token
      }
      // Only supported delegated credential types require gcloud. A rejected file
      // must not be retried through another implementation or another identity.
      if (!result.delegate) throw new UnusableKeyError(source)
    }
    const command = await adcCommand(subprocess, host, runSignal)
    const explicit = source === 'env' ? path : undefined
    const cloudSdkConfig = optionalPath(readEnv(host, 'CLOUDSDK_CONFIG'), host)
    const handle = subprocess.spawn({
      argv: command.argv, cwd: command.cwd,
      env: {
        ...buildProxyEnv({ url: proxy?.url, bypass: proxy?.bypass }),
        ...command.env,
        CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
        ...(source === 'gcloud' ? { GOOGLE_APPLICATION_CREDENTIALS: undefined } : {}),
        ...(explicit ? { GOOGLE_APPLICATION_CREDENTIALS: explicit } : {}),
        ...(cloudSdkConfig ? { CLOUDSDK_CONFIG: cloudSdkConfig } : {}),
      },
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 2_048 } },
      signal: runSignal, graceMs: 1_000,
    })
    const result = await handle.done
    runSignal.throwIfAborted()
    const stdout = result.exitCode === 0 ? handle.collected.stdout?.readFrom(0) : undefined
    const token = stdout?.lossy === false ? stdout.text.trim() : ''
    if (!/^[A-Za-z0-9._~+/-]+={0,2}$/u.test(token)) throw new Error('ADC unavailable')
    deps.onSource?.(explicit ? 'environment' : 'gcloud')
    return token
  } catch (error) {
    if (signal.aborted) throw llmError('Vertex AI 请求已取消', 'CANCELLED')
    if (deadline.aborted) throw llmError('Vertex AI ADC 获取访问令牌超时', 'TIMEOUT')
    if (error instanceof UnusableKeyError) throw llmError(EXPLICIT_AUTH_MESSAGES[error.source], 'AUTH')
    if (host.mode === 'gcloud') throw llmError(EXPLICIT_AUTH_MESSAGES.gcloud, 'AUTH')
    throw llmError('Vertex AI 无法获取 ADC 访问令牌；请检查宿主 PATH 上的 Google Cloud CLI 和应用默认凭据', 'AUTH')
  }
}

const EXPLICIT_AUTH_MESSAGES = {
  setting: 'Vertex AI 服务账号密钥不可用；请检查宿主上的绝对路径和 service_account JSON，或确认密钥仍有效。',
  env: 'Vertex AI 无法使用 GOOGLE_APPLICATION_CREDENTIALS；请检查宿主环境中的文件路径、凭据内容或密钥有效性。',
  default: 'Vertex AI 无法使用默认 ADC 文件，请检查本机应用默认凭据或重新配置凭据来源。',
  gcloud: 'Vertex AI 无法从 gcloud ADC 获取令牌，请确认 DSH 宿主已安装 gcloud，并由同一系统用户完成 gcloud auth application-default login。',
} as const

class UnusableKeyError extends Error {
  constructor(readonly source: keyof typeof EXPLICIT_AUTH_MESSAGES) { super() }
}

/** Only forward our own static diagnostics, never upstream errors or paths. */
export function vertexCredentialErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  return Object.values(EXPLICIT_AUTH_MESSAGES).find(message => message === error.message)
}

function readEnv(host: AdcEnvironment, name: string): string | undefined {
  if (host.platform !== 'win32') return host.env[name]
  return host.env[name] ?? Object.entries(host.env).find(([key]) => key.toUpperCase() === name)?.[1]
}

function optionalPath(raw: string | undefined, host: AdcEnvironment): string | undefined {
  let path = raw?.trim()
  if (!path) return undefined
  if (host.platform !== 'win32') return isAbsolute(path) ? path : undefined
  if ((path[0] === '"' || path[0] === "'") && path.at(-1) === path[0]) path = path.slice(1, -1)
  path = path.replace(/%([A-Z_][A-Z0-9_()]*)%/giu, (_, name: string) => readEnv(host, name.toUpperCase()) ?? '%' + name + '%')
  // Local, rooted drive paths only; UNC/device and drive-relative paths are not
  // credential paths this plugin opens. Do not pass this string to a shell.
  if (!/^[A-Z]:[\\/]/iu.test(path) || /[\u0000-\u001f<>:"|?*]/u.test(path.slice(2)) || /%[A-Z_][A-Z0-9_()]*%/iu.test(path)) return undefined
  return win32.normalize(path)
}

const SOURCE_LABEL = { setting: 'service-account', env: 'environment', default: 'adc-file', gcloud: 'gcloud' } as const

function effectiveMode(host: AdcEnvironment): VertexAuthMode {
  return host.mode ?? (host.serviceAccountKey?.trim() ? 'service-account' : 'auto')
}

/** Describe the local selection. No credentials are opened and no token is requested. */
export function describeVertexCredential(host: AdcEnvironment) {
  return { mode: effectiveMode(host), source: SOURCE_LABEL[credentialSelection(host).source] }
}

function credentialSelection(host: AdcEnvironment): { source: keyof typeof SOURCE_LABEL; path?: string } {
  const mode = effectiveMode(host)
  if (mode === 'service-account') return { source: 'setting', path: optionalPath(host.serviceAccountKey, host) }
  if (mode === 'gcloud') return { source: 'gcloud' }
  const explicit = readEnv(host, 'GOOGLE_APPLICATION_CREDENTIALS')
  if (mode === 'environment' || explicit?.trim()) return { source: 'env', path: optionalPath(explicit, host) }
  const appData = optionalPath(readEnv(host, 'APPDATA'), host)
  const base = optionalPath(readEnv(host, 'CLOUDSDK_CONFIG'), host)
    || (host.platform === 'win32' ? (appData ? win32.join(appData, 'gcloud') : win32.join(host.home, 'AppData', 'Roaming', 'gcloud')) : posix.join(host.home, '.config', 'gcloud'))
  const path = (host.platform === 'win32' ? win32 : posix).join(base, 'application_default_credentials.json')
  return existsSync(path) ? { source: 'default', path } : { source: 'gcloud' }
}

async function tokenFromFile(path: string, signal: AbortSignal, deps: AdcFetch, serviceAccountOnly: boolean): Promise<{ token?: string; delegate?: boolean }> {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')) } catch { return {} }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const cred = raw as Record<string, unknown>
  if (!trustedTokenUri(cred)) return {}
  const type = typeof cred.type === 'string' ? cred.type : ''
  if (serviceAccountOnly && type !== 'service_account') return {}
  if (type === 'external_account' || type === 'external_account_authorized_user' || type === 'impersonated_service_account') return { delegate: true }
  let form: URLSearchParams
  try {
    if (type === 'service_account') {
      const email = text(cred.client_email)
      const key = text(cred.private_key).replace(/\\n/gu, '\n')
      if (!email || !key.includes('PRIVATE KEY')) return {}
      form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(email, key, text(cred.private_key_id)) })
    } else if (type === 'authorized_user') {
      const clientId = text(cred.client_id)
      const secret = text(cred.client_secret)
      const refresh = text(cred.refresh_token)
      if (!clientId || !secret || !refresh) return {}
      form = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: secret, refresh_token: refresh })
    } else return {}
  } catch { return {} }
  const doFetch = deps.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
  try {
    const response = await doFetch(TOKEN_URI, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    if (!response.ok || response.redirected) {
      await response.body?.cancel()
      return {}
    }
    const body: unknown = await response.json().catch(() => undefined)
    const token = body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).access_token
      : undefined
    if (typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+={0,2}$/u.test(token)) return {}
    return { token }
  } catch { return {} }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

// Impersonated credentials can wrap another credential document. Apply the same
// fixed OAuth destination to each source before handing a delegated type to gcloud.
function trustedTokenUri(credential: Record<string, unknown>): boolean {
  let source = credential
  while (true) {
    if ('token_uri' in source && source.token_uri !== TOKEN_URI) return false
    if (!('source_credentials' in source)) return true
    const nested = source.source_credentials
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return false
    source = nested as Record<string, unknown>
  }
}

function signJwt(email: string, privateKey: string, keyId: string): string {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT', ...(keyId ? { kid: keyId } : {}) }
  const claims = { iss: email, sub: email, aud: TOKEN_URI, scope: TOKEN_SCOPE, iat: now, exp: now + 3600 }
  const input = `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  const signer = createSign('RSA-SHA256')
  signer.update(input)
  signer.end()
  return `${input}.${signer.sign(privateKey, 'base64url')}`
}

async function adcCommand(subprocess: ProcessPort, host: AdcEnvironment, signal: AbortSignal): Promise<{ argv: readonly string[]; cwd: string; env?: NodeJS.ProcessEnv }> {
  if (host.platform !== 'win32') {
    const gcloud = await subprocess.resolveExecutable('gcloud', undefined, signal)
    if (!posix.isAbsolute(gcloud)) throw new Error('Expected absolute gcloud path')
    return { argv: [gcloud, ...ADC_ARGS], cwd: host.home }
  }
  const path = Object.entries(host.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
  const pathDirs = path.split(';').map(entry => entry.trim().replace(/^"(.*)"$/u, '$1')).filter(isLocalWindowsPath)
  if (pathDirs.length === 0) throw new Error('No absolute PATH entries')
  const gcloud = await subprocess.resolveExecutable('gcloud.cmd', { PATH: pathDirs.join(';') }, signal)
  if (!isLocalWindowsPath(gcloud) || win32.basename(gcloud).toLowerCase() !== 'gcloud.cmd') throw new Error('Expected absolute gcloud.cmd path')
  const systemRoot = Object.entries(host.env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1] ?? ''
  if (!isLocalWindowsPath(systemRoot)) throw new Error('Expected Windows SystemRoot')
  const cwd = win32.dirname(gcloud)
  const cmd = await subprocess.resolveExecutable(win32.join(systemRoot, 'System32', 'cmd.exe'), undefined, signal)
  if (cmd.toLowerCase() !== win32.join(systemRoot, 'System32', 'cmd.exe').toLowerCase()) throw new Error('Unexpected cmd.exe path')
  // Explicitly invoke the shim in the validated CLI directory (also first on PATH).
  // No filesystem path, project, region, or prompt is interpolated into the shell command.
  return { argv: [cmd, '/d', '/v:off', '/c', '.\\gcloud.cmd', ...ADC_ARGS], cwd, env: { PATH: [cwd, ...pathDirs].join(';') } }
}

function isLocalWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(path) && !/[\u0000-\u001f<>"|?*%&^!]/u.test(path)
}
