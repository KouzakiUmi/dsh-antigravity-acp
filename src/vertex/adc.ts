import { createSign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { posix, win32 } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { llmError } from '../runtime/llm-error.js'
import { buildProxyEnv } from '../runtime/proxy-env.js'
import type { ResolvedProxy } from '../runtime/proxy-env.js'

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
}

interface AdcFetch {
  fetch?: typeof fetch
}

/**
 * Resolve an already-configured ADC access token in memory; never print/copy
 * subprocess output. A credentials file Google's own libraries would read is
 * exchanged in process (authorized_user or service_account); gcloud's CLI is
 * the fallback when no such file exists.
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
    const credentialsFile = credentialFile(host)
    if (credentialsFile !== undefined) {
      const token = await tokenFromFile(credentialsFile, runSignal, deps)
      if (token !== undefined) return token
      // 显式配置的 SA 密钥不可用时直接报错，不静默退回 ADC 或 gcloud：
      // 用户指定了身份来源，换回别的身份会拿到难以排查的权限错误。
      if (host.serviceAccountKey !== undefined) throw new UnusableKeyError()
    }
    const command = await adcCommand(subprocess, host, runSignal)
    const explicit = host.env.GOOGLE_APPLICATION_CREDENTIALS
    const handle = subprocess.spawn({
      argv: command.argv, cwd: command.cwd,
      env: {
        ...buildProxyEnv({ url: proxy?.url, bypass: proxy?.bypass }),
        ...command.env,
        CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
        ...(explicit ? { GOOGLE_APPLICATION_CREDENTIALS: explicit } : {}),
      },
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 2_048 } },
      signal: runSignal, graceMs: 1_000,
    })
    const result = await handle.done
    runSignal.throwIfAborted()
    const stdout = result.exitCode === 0 ? handle.collected.stdout?.readFrom(0) : undefined
    const token = stdout?.lossy === false ? stdout.text.trim() : ''
    if (!/^[A-Za-z0-9._~+/-]+={0,2}$/u.test(token)) throw new Error('ADC unavailable')
    return token
  } catch (error) {
    if (signal.aborted) throw llmError('Vertex AI 请求已取消', 'CANCELLED')
    if (deadline.aborted) throw llmError('Vertex AI ADC 获取访问令牌超时', 'TIMEOUT')
    if (error instanceof UnusableKeyError) {
      throw llmError('Vertex AI 服务账号密钥不可用；请检查路径是否正确、文件是否为完整的 service_account JSON（含 private_key）', 'AUTH')
    }
    throw llmError('Vertex AI 无法获取 ADC 访问令牌；请检查宿主 PATH 上的 Google Cloud CLI 和应用默认凭据', 'AUTH')
  }
}

/** 配置了服务账号密钥但它不可解析或换发失败；不退回其他身份来源。 */
class UnusableKeyError extends Error {}

/** The credentials file Google's libraries read, or undefined when there is none. */
function credentialFile(host: AdcEnvironment): string | undefined {
  const configured = host.serviceAccountKey?.trim()
  if (configured) return configured
  const explicit = host.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  if (explicit) return explicit
  const base = host.env.CLOUDSDK_CONFIG?.trim()
    || (host.platform === 'win32' && host.env.APPDATA ? join(host.env.APPDATA, 'gcloud') : join(host.home, '.config', 'gcloud'))
  const path = join(base, 'application_default_credentials.json')
  return existsSync(path) ? path : undefined
}

/** Exchange a credentials file for an access token, or undefined when it is unusable. */
async function tokenFromFile(path: string, signal: AbortSignal, deps: AdcFetch): Promise<string | undefined> {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const cred = raw as Record<string, unknown>
  const type = typeof cred.type === 'string' ? cred.type : ''
  const tokenUri = typeof cred.token_uri === 'string' && cred.token_uri ? cred.token_uri : TOKEN_URI
  let form: URLSearchParams
  try {
    if (type === 'service_account') {
      const email = text(cred.client_email)
      const key = text(cred.private_key).replace(/\\n/gu, '\n')
      if (!email || !key.includes('PRIVATE KEY')) return undefined
      form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(email, key, text(cred.private_key_id), tokenUri) })
    } else if (type === 'authorized_user') {
      const clientId = text(cred.client_id)
      const secret = text(cred.client_secret)
      const refresh = text(cred.refresh_token)
      if (!clientId || !secret || !refresh) return undefined
      form = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, client_secret: secret, refresh_token: refresh })
    } else return undefined
  } catch { return undefined }
  const doFetch = deps.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
  try {
    const response = await doFetch(tokenUri, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    const body: unknown = await response.json().catch(() => undefined)
    const token = body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).access_token
      : undefined
    if (!response.ok || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+={0,2}$/u.test(token)) return undefined
    return token
  } catch { return undefined }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function signJwt(email: string, privateKey: string, keyId: string, tokenUri: string): string {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT', ...(keyId ? { kid: keyId } : {}) }
  const claims = { iss: email, sub: email, aud: tokenUri, scope: TOKEN_SCOPE, iat: now, exp: now + 3600 }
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