import { describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { describeVertexCredential, readVertexAccessToken } from '../src/vertex/adc.js'

function mockProcess(text = 'fixture-access-token\r\n', exitCode = 0, lossy = false) {
  const handle: SubprocessHandle = {
    stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
    collected: { stdout: { readFrom: () => ({ text, nextOffset: text.length, lossy }) } },
    done: Promise.resolve({ exitCode, signal: null }), terminate: vi.fn(), waitForExit: async () => true,
  }
  return { spawn: vi.fn<SubprocessRuntime['spawn']>().mockReturnValue(handle), resolveExecutable: vi.fn<SubprocessRuntime['resolveExecutable']>() }
}

describe('Vertex ADC subprocess', () => {
  it('pins an explicit gcloud selection even with both file sources configured', async () => {
    const service = mockProcess()
    service.resolveExecutable.mockResolvedValue('/usr/bin/gcloud')
    const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: '/ignored/env.json' },
      serviceAccountKey: '/ignored/key.json', mode: 'gcloud' as const }
    const fetch = vi.fn<typeof globalThis.fetch>()
    const onSource = vi.fn()
    expect(describeVertexCredential(host)).toEqual({ mode: 'gcloud', source: 'gcloud' })
    await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch, onSource })).resolves.toBe('fixture-access-token')
    expect(onSource).toHaveBeenCalledWith('gcloud')
    expect(service.spawn).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ GOOGLE_APPLICATION_CREDENTIALS: undefined }) }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps explicit modes and older profiles distinguishable without opening credentials', async () => {
    const host = { platform: 'linux', home: '/home/fixture', env: {}, serviceAccountKey: '/ignored/key.json' }
    expect(describeVertexCredential(host)).toMatchObject({ mode: 'service-account', source: 'service-account' })
    expect(describeVertexCredential({ ...host, mode: 'auto' })).toMatchObject({ mode: 'auto', source: 'gcloud' })
    const service = mockProcess()
    for (const mode of ['environment', 'service-account'] as const) {
      const selected = { ...host, mode, serviceAccountKey: '' }
      expect(describeVertexCredential(selected).source).toBe(mode)
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, selected))
        .rejects.toMatchObject({ code: 'AUTH' })
    }
    expect(service.resolveExecutable).not.toHaveBeenCalled()
    expect(service.spawn).not.toHaveBeenCalled()
  })
  it('uses fixed executable argv and bounded, in-memory collection', async () => {
    const service = mockProcess()
    service.resolveExecutable.mockResolvedValue('/usr/local/bin/gcloud')
    await expect(readVertexAccessToken(service, new AbortController().signal, undefined, { platform: 'linux', home: '/home/fixture', env: {} })).resolves.toBe('fixture-access-token')
    expect(service.spawn).toHaveBeenCalledWith(expect.objectContaining({
      argv: ['/usr/local/bin/gcloud', 'auth', 'application-default', 'print-access-token'], cwd: '/home/fixture',
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 2_048 } },
    }))
  })

  it('on Windows resolves only absolute PATH entries and invokes the validated shim with fixed cmd argv', async () => {
    const service = mockProcess()
    const bin = 'C:\\Program Files\\Google Cloud SDK\\bin'
    const cmd = 'C:\\Windows\\System32\\cmd.exe'
    service.resolveExecutable.mockResolvedValueOnce(`${bin}\\gcloud.cmd`).mockResolvedValueOnce(cmd)
    const env = { Path: `;.;relative;${bin};E:\\%bad%`, SystemRoot: 'C:\\Windows' }
    await expect(readVertexAccessToken(service, new AbortController().signal, undefined, { platform: 'win32', home: 'C:\\Users\\Fixture', env })).resolves.toBe('fixture-access-token')
    expect(service.resolveExecutable).toHaveBeenNthCalledWith(1, 'gcloud.cmd', { PATH: bin }, expect.any(AbortSignal))
    expect(service.resolveExecutable).toHaveBeenNthCalledWith(2, cmd, undefined, expect.any(AbortSignal))
    expect(service.spawn).toHaveBeenCalledWith(expect.objectContaining({ cwd: bin, argv: [cmd, '/d', '/v:off', '/c', '.\\gcloud.cmd', 'auth', 'application-default', 'print-access-token'] }))
  })

  it.each([['not a token\nfixture', 0, false], ['fixture-secret', 1, false], ['fixture-secret', 0, true]])('does not expose failed stdout (%s)', async (text, exitCode, lossy) => {
    const service = mockProcess(text, exitCode, lossy)
    service.resolveExecutable.mockResolvedValue('/usr/local/bin/gcloud')
    await expect(readVertexAccessToken(service, new AbortController().signal, undefined, { platform: 'linux', home: '/home/fixture', env: {} })).rejects.toMatchObject({ code: 'AUTH', message: expect.not.stringContaining('fixture') })
  })
})

describe('Vertex credentials file', () => {
  function workspace() {
    const dir = mkdtempSync(join(tmpdir(), 'vertex-adc-'))
    return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
  }

  it('exchanges an authorized_user file for a token without spawning gcloud', async () => {
    const { dir, cleanup } = workspace()
    try {
      const file = join(dir, 'adc.json')
      writeFileSync(file, JSON.stringify({
        type: 'authorized_user', client_id: 'fixture-client', client_secret: 'fixture-secret',
        refresh_token: 'fixture-refresh', quota_project_id: 'fixture-project',
      }))
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'fixture-file-token' }))
      const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: file } }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).resolves.toBe('fixture-file-token')
      expect(service.spawn).not.toHaveBeenCalled()
      expect(String(fetch.mock.calls[0]?.[0])).toBe('https://oauth2.googleapis.com/token')
      expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('grant_type=refresh_token')
    } finally { cleanup() }
  })

  it('signs a service_account file for the Google OAuth token endpoint', async () => {
    const { dir, cleanup } = workspace()
    try {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      })
      const file = join(dir, 'sa.json')
      writeFileSync(file, JSON.stringify({
        type: 'service_account', client_email: 'fixture@fixture.iam.gserviceaccount.com',
        private_key: privateKey, private_key_id: 'fixture-key', token_uri: 'https://oauth2.googleapis.com/token',
      }))
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'fixture-sa-token' }))
      const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: file } }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).resolves.toBe('fixture-sa-token')
      expect(service.spawn).not.toHaveBeenCalled()
      const body = String(fetch.mock.calls[0]?.[1]?.body)
      expect(body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer')
      expect(new URLSearchParams(body).get('assertion')?.split('.')).toHaveLength(3)
    } finally { cleanup() }
  })

  it('prefers the configured service account key over the ADC chain', async () => {
    const { dir, cleanup } = workspace()
    try {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      })
      const file = join(dir, 'configured-sa.json')
      writeFileSync(file, JSON.stringify({
        type: 'service_account', client_email: 'runner@fixture.iam.gserviceaccount.com',
        private_key: privateKey, private_key_id: 'fixture-key', token_uri: 'https://oauth2.googleapis.com/token',
      }))
      // ADC 链上另有一个可用文件，用来证明配置路径优先。
      const adc = join(dir, 'adc.json')
      writeFileSync(adc, JSON.stringify({
        type: 'authorized_user', client_id: 'fixture-client', client_secret: 'fixture-secret',
        refresh_token: 'fixture-refresh',
      }))
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'fixture-configured-token' }))
      const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: adc }, serviceAccountKey: file }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).resolves.toBe('fixture-configured-token')
      expect(service.spawn).not.toHaveBeenCalled()
      expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('jwt-bearer')
    } finally { cleanup() }
  })

  it('fails instead of falling back when the configured key is unusable', async () => {
    const { dir, cleanup } = workspace()
    try {
      const file = join(dir, 'broken-sa.json')
      writeFileSync(file, '{"type":"service_account"}')
      const service = mockProcess()
      const host = { platform: 'linux', home: '/home/fixture', env: {}, serviceAccountKey: file }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, {})).rejects.toThrow('服务账号密钥不可用')
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it('rejects a broken explicit environment file instead of changing identity', async () => {
    const { dir, cleanup } = workspace()
    try {
      const file = join(dir, 'broken.json')
      writeFileSync(file, '{"type":"authorized_user"}')
      const service = mockProcess()
      service.resolveExecutable.mockResolvedValue('/usr/local/bin/gcloud')
      const fetch = vi.fn<typeof globalThis.fetch>()
      const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: file } }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).rejects.toMatchObject({ code: 'AUTH', message: expect.stringContaining('GOOGLE_APPLICATION_CREDENTIALS') })
      expect(fetch).not.toHaveBeenCalled()
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it('does not use a user ADC in the explicit service-account field', async () => {
    const { dir, cleanup } = workspace()
    try {
      const file = join(dir, 'user.json')
      writeFileSync(file, '{"type":"authorized_user","client_id":"id","client_secret":"secret","refresh_token":"refresh"}')
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>()
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, {
        platform: process.platform, home: dir, env: {}, serviceAccountKey: file,
      }, { fetch })).rejects.toMatchObject({ code: 'AUTH', message: expect.stringContaining('服务账号密钥不可用') })
      expect(fetch).not.toHaveBeenCalled()
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it('validates the fixed OAuth token URI before exchanging or delegating any credential file', async () => {
    const { dir, cleanup } = workspace()
    try {
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>()
      const file = join(dir, 'adc.json')
      const host = { platform: process.platform, home: dir, env: { GOOGLE_APPLICATION_CREDENTIALS: file } }
      const base = { type: 'authorized_user', client_id: 'test', client_secret: 'test', refresh_token: 'test' }
      const tokenUris = ['http://oauth2.googleapis.com/token', 'https://fixture.invalid/token', 'https://user@oauth2.googleapis.com/token',
        'https://oauth2.googleapis.com:443/token', 'https://oauth2.googleapis.com/token?arg=1', 'https://oauth2.googleapis.com/token#part',
        'https://oauth2.googleapis.com/other', '', null, 42]
      const delegated = { type: 'external_account', token_uri: 'https://fixture.invalid/token' }
      for (const config of [...tokenUris.map(token_uri => ({ ...base, token_uri })), delegated,
        { type: 'impersonated_service_account', source_credentials: delegated }]) {
        writeFileSync(file, JSON.stringify(config))
        await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).rejects.toMatchObject({ code: 'AUTH' })
      }
      expect(fetch).not.toHaveBeenCalled()
      expect(service.resolveExecutable).not.toHaveBeenCalled()
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it('rejects broken or redirected default ADC exchanges without retrying via gcloud', async () => {
    const { dir, cleanup } = workspace()
    try {
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.redirect('https://fixture.invalid/elsewhere', 307))
      const host = { platform: process.platform, home: dir, env: { CLOUDSDK_CONFIG: dir } }
      const file = join(dir, 'application_default_credentials.json')
      const call = () => readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })
      const base = { type: 'authorized_user', client_id: 'test', client_secret: 'test', refresh_token: 'test' }
      for (const data of ['{', JSON.stringify({ type: 'unknown' }), JSON.stringify({ ...base, token_uri: 'https://fixture.invalid/token' })]) {
        writeFileSync(file, data)
        await expect(call()).rejects.toMatchObject({ code: 'AUTH', message: expect.stringContaining('默认 ADC 文件') })
      }
      expect(fetch).not.toHaveBeenCalled()
      writeFileSync(file, JSON.stringify(base))
      await expect(call()).rejects.toMatchObject({ code: 'AUTH' })
      expect(fetch).toHaveBeenCalledOnce()
      expect(fetch).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.objectContaining({ redirect: 'error' }))
      expect(service.resolveExecutable).not.toHaveBeenCalled()
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it('passes the same explicit federated ADC path to the CLI', async () => {
    const { dir, cleanup } = workspace()
    try {
      const file = join(dir, 'external.json')
      writeFileSync(file, '{"type":"external_account"}')
      const service = mockProcess()
      service.resolveExecutable.mockResolvedValue('/usr/local/bin/gcloud')
      const host = { platform: 'linux', home: '/home/fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: file } }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host)).resolves.toBe('fixture-access-token')
      expect(service.spawn).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ GOOGLE_APPLICATION_CREDENTIALS: file }) }))
    } finally { cleanup() }
  })

  it.skipIf(process.platform !== 'win32').each(['setting', 'env', 'forward-slash'])('reads a Windows key via %s (Unicode, spaces, UTF-8 BOM)', async (source) => {
    const { dir, cleanup } = workspace()
    try {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      })
      const file = join(dir, 'Vertex 服务账号 key.json')
      writeFileSync(file, '\uFEFF' + JSON.stringify({
        type: 'service_account', client_email: 'fixture@fixture.iam.gserviceaccount.com', private_key: privateKey,
      }))
      const service = mockProcess()
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ access_token: 'fixture-sa-token' }))
      const host = { platform: 'win32', home: dir, env: { AppData: dir, ...(source === 'env' ? { Google_Application_Credentials: "'%appdata%\\Vertex 服务账号 key.json'" } : {}) },
        serviceAccountKey: source === 'setting' ? '"%APPDATA%\\Vertex 服务账号 key.json"' : source === 'forward-slash' ? file.replaceAll('\\', '/') : undefined }
      await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).resolves.toBe('fixture-sa-token')
      expect(fetch).toHaveBeenCalledOnce()
      expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('jwt-bearer')
      expect(service.spawn).not.toHaveBeenCalled()
    } finally { cleanup() }
  })

  it.each(['C:relative.json', '%MISSING%\\key.json', '\\\\server\\share\\key.json'])('reports an invalid Windows credential path without echoing it', async (path) => {
    const service = mockProcess()
    const fetch = vi.fn<typeof globalThis.fetch>()
    const host = { platform: 'win32', home: 'C:\\Fixture', env: { GOOGLE_APPLICATION_CREDENTIALS: path } }
    await expect(readVertexAccessToken(service, new AbortController().signal, undefined, host, { fetch })).rejects.toMatchObject({
      code: 'AUTH', message: expect.not.stringContaining(path),
    })
    expect(service.spawn).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

})
