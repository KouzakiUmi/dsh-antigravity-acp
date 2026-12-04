// Run with the installed Desktop Electron in Node mode after building the bundle.
// No Profile or credential is loaded. Google API responses are synthetic; no generation is requested.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { registerHooks, syncBuiltinESMExports } = require('node:module')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

async function main() {
  const installDir = process.env.DSH_INSTALL_DIR
  if (!process.versions.electron || !installDir || path.basename(installDir) !== 'app.asar') {
    throw new Error('Run with the installed Desktop Electron, ELECTRON_RUN_AS_NODE=1, and DSH_INSTALL_DIR pointing to app.asar')
  }
  const modules = path.join(installDir, 'node_modules')
  const rootDir = path.join(__dirname, '..')
  const dist = pathToFileURL(path.join(rootDir, 'dist') + path.sep).href
  const readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const manifest = readManifest(rootDir)
  const host = (pkg) => {
    const dir = path.join(modules, pkg)
    return pathToFileURL(path.join(dir, readManifest(dir).main)).href
  }
  const peers = new Set(Object.keys(manifest.peerDependencies))
  const coreImports = new Set()
  const semver = require(path.join(modules, 'semver'))
  const { createRuntimeResolution, evaluatePluginCompatibility, getDshRuntimeVersion, readPluginMeta } = await import(host('@deepseek-ai/dsh-app-boot'))
  const metadataParent = pathToFileURL(path.join(rootDir, 'package.json')).href
  for (const [suffix, title] of [['', 'Google One'], ['/aistudio', 'AI Studio'], ['/vertex', 'Vertex AI'], ['/colab', 'Google Colab'], ['/antigravity', 'Antigravity ACP']]) {
    const meta = readPluginMeta(manifest.name + suffix, metadataParent)
    assert.deepEqual(meta?.title, { en: title, zh: title })
    assert(meta?.description?.en && meta?.description?.zh && !meta.error)
  }
  const runtime = getDshRuntimeVersion()
  assert.equal(evaluatePluginCompatibility(manifest, {}, runtime), undefined)
  assert(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.3'), 'The previous core baseline must be rejected')
  // Verify the actual installation's resolution table before exercising the entries in isolation.
  const { entries } = await createRuntimeResolution({ installAnchor: path.join(installDir, 'package.json') })
  const runtimePackages = new Map(entries.map(entry => [entry.name, entry]))
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    const version = readManifest(path.join(modules, name)).version
    assert(semver.satisfies(version, range), `${name}@${version} fails the npm peer range ${range}`)
    assert.equal(runtimePackages.get(name)?.version, version, `${name} is not provided at the expected version by the host`)
  }
  // Core imports must resolve to the installed packages, never the checkout's test copies.
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(dist)) {
        if (specifier.startsWith('@deepseek-ai/dsh-')) {
          assert(peers.has(specifier), `${specifier} must be a shared host peer`)
          coreImports.add(specifier)
        }
        if (peers.has(specifier)) return next(host(specifier), context)
      }
      return next(specifier, context)
    },
  })
  const [{ Context }, { CredentialProvider }, { default: Llm, LlmError }, { default: Typert }, bundle, studio, vertex, { llmError }] = await Promise.all([
    import(host('@deepseek-ai/cordis')),
    import(host('@deepseek-ai/dsh-credentials')),
    import(host('@deepseek-ai/dsh-llm')),
    import(host('@deepseek-ai/dsh-typert-registry')),
    import(dist + 'index.js'),
    import(dist + 'aistudio/index.js'),
    import(dist + 'vertex/index.js'),
    import(dist + 'runtime/llm-error.js'),
  ])
  const colab = await import('dsh-google-one/colab')
  const antigravity = await import('dsh-google-one/antigravity')
  const colabPatch = fs.readFileSync(path.join(rootDir, 'cordis.patch.yml'), 'utf8')
  for (const name of ['dsh-credentials', 'dsh-llm', 'dsh-typert-protocol']) {
    assert(coreImports.has(`@deepseek-ai/${name}`), `${name} was not exercised as a host import`)
  }
  assert.match(colabPatch, /- id: google-one-colab\s+name: dsh-google-one\/colab\s+disabled: true\s+inject: \[tools, subprocess\]/)
  assert.equal(colab.name, 'google-one-colab')
  assert.match(colabPatch, /- id: google-one-antigravity\s+name: dsh-google-one\/antigravity\s+disabled: true/)
  assert.equal(antigravity.name, 'google-one-antigravity')
  const scratch = fs.mkdtempDisposableSync(path.join(fs.realpathSync(tmpdir()), 'dsh-agy-compat-'))
  const originalFetch = globalThis.fetch
  const fixtureKey = 'fixture-key-never-sent'
  const credentialStatus = { configured: true, writable: true, source: 'file', masked: '***sent' }
  const credentialCalls = []
  let catalogRequests = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.hostname, 'generativelanguage.googleapis.com')
    assert.equal(url.pathname, '/v1beta/models')
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('x-goog-api-key'), fixtureKey)
    catalogRequests++
    return Response.json({ models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }] })
  }
  // The probe never loads the user's profile.
  process.env.DSH_HOME = path.join(scratch.path, 'profile')
  process.env.AGY_ACP_HOME = path.join(scratch.path, 'install')
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS
  process.env.CLOUDSDK_CONFIG = path.join(scratch.path, 'gcloud')
  // Prevent any library fallback from discovering the user's credentials.
  process.env.USERPROFILE = process.env.HOME = path.join(scratch.path, 'home')
  const ctx = new Context()
  const typertFiber = ctx.plugin(Typert)
  const llmFiber = ctx.plugin(Llm)
  ctx.provide('subprocess', { spawn() { assert.fail('Unexpected subprocess') } })
  // A Cordis Service is accessed through a caller-bound proxy on Desktop.
  class FixtureCredentials extends CredentialProvider {
    async describe(ref) {
      assert.equal(ref, 'AISTUDIO_API_KEY')
      credentialCalls.push('describe')
      return credentialStatus
    }
    async resolve(ref) {
      assert.equal(ref, 'AISTUDIO_API_KEY')
      credentialCalls.push('resolve')
      return { value: fixtureKey, source: 'file' }
    }
  }
  const credentialsFiber = ctx.plugin(FixtureCredentials)
  // Start with both API routes disabled; update through the same event as the Loader.
  const config = { vertexProject: 'fixture-project', vertexLocation: 'global', vertexModels: ['gemini-4-hydrogen'], proxyBypass: '*' }
  let hostFiber, studioFiber, vertexFiber
  try {
    await Promise.all([typertFiber.inertia, llmFiber.inertia, credentialsFiber.inertia])
    // Use the installed host tools and profile-independent stub services. The
    // registration check must never open the network, read an account, or spawn agy.
    await checkAntigravityDelegation(Context, antigravity, await import(host('@deepseek-ai/dsh-experimental-tool-subagent-oar')))
    await checkAntigravitySettings(Context, host, bundle, scratch.path, metadataParent)
    hostFiber = ctx.plugin({ inject: ['llm', 'subprocess'], apply(scope) { bundle.apply(scope, config) } })
    await hostFiber.inertia
    studioFiber = ctx.plugin(studio)
    vertexFiber = ctx.plugin(vertex)
    await Promise.all([studioFiber.inertia, vertexFiber.inertia])
    const providers = () => ctx.llm.listProviders().map(({ id }) => id)
    assert.deepEqual(providers(), [])
    assert.equal(ctx.typert.listPackages().filter(({ package: name }) => name === manifest.name).length, 1)
    const vertexService = ctx.get('agyVertex')
    const vertexScope = { project: config.vertexProject, location: config.vertexLocation }
    assert.equal(typeof vertexService?.models, 'function')
    await checkVertexAuthSelection(vertexService, vertexScope, scratch.path)
    const studioService = ctx.get('agyAistudio')
    assert.deepEqual(await studioService.keyStatus(), { status: 'ok', ...credentialStatus })
    assert.deepEqual(credentialCalls, ['describe'])
    assert.equal(catalogRequests, 0)
    assert.equal((await vertexService.quotas({ scope: { project: 'another-fixture', location: 'global' } })).status, 'error')
    assert.equal((await vertexService.models(vertexScope)).status, 'error')

    config.vertexEnabled = true
    config.aistudioEnabled = true
    ctx.emit('loader/volatile-update', [['vertexEnabled'], ['aistudioEnabled']])
    assert.deepEqual(new Set(providers()), new Set(['aistudio', 'vertex-ai']))
    const catalog = await studioService.models({ force: true })
    assert.equal(catalog.status, 'ok', catalog.message)
    assert.deepEqual(catalog.models.map(row => row.id), ['aistudio-gemini-4-hydrogen'])
    assert(credentialCalls.includes('resolve'))
    assert.equal(catalogRequests, 1)

    for (const provider of ['aistudio', 'vertex-ai']) {
      const rows = await ctx.llm.listModels(provider)
      assert.deepEqual(rows.map(row => [row.provider, row.id, row.name]), [[provider, 'gemini-4-hydrogen', '4 Hydrogen']])
      const oldId = `${provider}-gemini-4-hydrogen`
      for (const id of ['gemini-4-hydrogen', oldId]) {
        const resolved = await ctx.llm.resolveModelInfo(provider, id)
        assert.deepEqual([resolved.provider, resolved.id, resolved.name], [provider, id, '4 Hydrogen'])
      }
      assert(!rows.some(row => row.id === oldId), 'Legacy aliases must not be advertised')
    }

    const cause = new Error('fixture cause')
    const failure = llmError('fixture diagnostic', 'AGY_LINK_CLOSED', { status: 503, providerRetryAfterMs: 50, cause })
    assert(failure instanceof LlmError)
    assert.deepEqual(failure.failure, { message: 'fixture diagnostic', code: 'AGY_LINK_CLOSED', status: 503, providerRetryAfterMs: 50 })
    assert.equal(failure.cause, cause)

    config.vertexEnabled = false
    config.aistudioEnabled = false
    ctx.emit('loader/volatile-update', [['vertexEnabled'], ['aistudioEnabled']])
    assert.deepEqual(providers(), [])
    assert.equal((await vertexService.models(vertexScope)).status, 'error')
    config.vertexEnabled = true
    ctx.emit('loader/volatile-update', [['vertexEnabled']])
    assert.deepEqual(new Set(providers()), new Set(['vertex-ai']))
    await vertexFiber.dispose()
    vertexFiber = undefined
    assert.deepEqual(providers(), [])
    assert.equal(ctx.get('antigravityVertexCatalog'), undefined)

    await hostFiber.dispose()
    hostFiber = undefined
    assert.equal(ctx.typert.getPackage(manifest.name, 'host'), undefined)
    console.log(`PASS: ${readManifest(installDir).version} / DSH ${readManifest(path.join(modules, '@deepseek-ai/dsh')).version}, peers, LLM routes, AI Studio credential status and catalog, Vertex auth selection, Colab, Antigravity component settings, registration and OAR mapping, Typert, cleanup, custom failures`)
  } finally {
    try {
      await vertexFiber?.dispose()
      await studioFiber?.dispose()
      await hostFiber?.dispose()
      await credentialsFiber.dispose()
      await llmFiber.dispose()
      await typertFiber.dispose()
    } finally {
      globalThis.fetch = originalFetch
      scratch.remove()
    }
  }
}

async function checkAntigravitySettings(Context, host, bundle, scratch, packageUrl) {
  const [boot, { default: Loader }, { default: Editor }, { default: Manager }, { default: Settings }] = await Promise.all([
    'dsh-app-boot', 'cordis-plugin-loader', 'dsh-config-editor', 'dsh-plugin-manager', 'dsh-settings',
  ].map(name => import(host('@deepseek-ai/' + name))))
  const dir = path.join(scratch, 'acp-settings')
  fs.mkdirSync(dir)
  const patchPath = path.join(dir, 'cordis.patch.yml')
  const baseConfig = path.join(dir, 'cordis.yml')
  fs.writeFileSync(baseConfig, '[]\n')
  fs.writeFileSync(patchPath, JSON.stringify([{ insert: [{ id: 'google-one-antigravity', name: 'dsh-google-one/antigravity', disabled: true }] }]))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, dsh: { profile: { bundles: [] } } }))
  const profile = { name: 'fixture', dir, patchPath, installAnchor: path.join(dir, 'package.json'), cwd: dir,
    home: path.join(dir, 'empty-home'), startedBundles: [], overlayPaths: [] }
  const ctx = new Context()
  try {
    ctx.provide('profileContext', profile)
    ctx.provide('llm', {})
    ctx.provide('subprocess', { spawn() { assert.fail('ACP settings spawned a process') } })
    ctx.provide('subagents', { registerProvider() { return () => {} } })
    await ctx.plugin(Loader).inertia
    const root = await boot.mountRootInclude(ctx, baseConfig, boot.readProfilePatches('dsh', profile), packageUrl)
    await root.fiber.await()
    for (const component of [Editor, Manager, Settings, bundle]) await ctx.plugin(component, {}).inertia
    const as = kind => ctx.extend({ invocation: { peer: { principal: { kind } } } }).get('agyAntigravity')
    const owner = as('owner')
    const before = await owner.read()
    assert.equal(before.status, 'ok')
    assert.deepEqual(before.config, { executable: '', singleUser: false, standaloneTool: true })
    assert.equal(before.enabled, false)
    assert.equal(before.writable, true)
    const request = { revision: before.revision, config: { ...before.config, singleUser: true } }
    assert.deepEqual(await ctx.get('agyAntigravity').save(request), { status: 'readonly', writable: false })
    assert.deepEqual(await as('guest').save(request), { status: 'readonly', writable: false })
    assert.equal((await owner.setEnabled({ revision: before.revision, enabled: true })).status, 'invalid')
    const saved = await owner.save(request)
    assert.equal(saved.status, 'ok')
    assert.equal(saved.config.singleUser, true)
    assert.equal(saved.enabled, false)
    assert.match(fs.readFileSync(patchPath, 'utf8'), /singleUser: true/)
    assert.equal((await owner.setEnabled({ revision: before.revision, enabled: true })).status, 'conflict')
    const deferred = await owner.setEnabled({ revision: saved.revision, enabled: true })
    assert.equal(deferred.status, 'restart-required')
    assert.equal(deferred.enabled, false)
    await boot.reconcileProfilePatches(ctx, boot.readProfilePatches('dsh', profile), 'dsh', ['google-one-antigravity'])
    const running = await owner.read()
    assert.equal(running.enabled, true)
    assert.equal((await owner.setEnabled({ revision: running.revision, enabled: false })).status, 'restart-required')
    await boot.reconcileProfilePatches(ctx, boot.readProfilePatches('dsh', profile), 'dsh')
    assert.equal((await owner.read()).enabled, false)
  } finally { await ctx.fiber.dispose() }
}

async function checkVertexAuthSelection(vertex, scope, scratch) {
  assert.deepEqual(await vertex.authStatus({ verify: false }), { mode: 'auto', source: 'gcloud', state: 'selected', ...scope })
  // The remote may report a configured source even if its file is missing. A passive
  // check must never read it, request tokens, or return the local pathname.
  const fakeCredential = path.join(scratch, 'must-not-read.json')
  const { readFile } = fs.promises
  let attempts = 0
  process.env.GOOGLE_APPLICATION_CREDENTIALS = fakeCredential
  try {
    fs.promises.readFile = function (file, ...options) {
      if (file === fakeCredential) {
        attempts++
        throw new Error('Passive Vertex auth selection attempted credential access')
      }
      return readFile.call(this, file, ...options)
    }
    syncBuiltinESMExports()
    assert.deepEqual(await vertex.authStatus({ verify: false }), { mode: 'auto', source: 'environment', state: 'selected', ...scope })
    assert.equal(attempts, 0)
  } finally {
    fs.promises.readFile = readFile
    syncBuiltinESMExports()
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS
  }
}

async function checkAntigravityDelegation(Context, component, oarTool) {
  const ctx = new Context()
  const providers = new Map()
  const tools = new Map()
  const tasks = []
  const standalone = Promise.withResolvers()
  const providerId = 'google-one-antigravity'
  function register(map, item) {
    map.set(item.name, item)
    if (item.name === 'subagent_antigravity') standalone.resolve()
    return () => { map.delete(item.name) }
  }
  try {
    ctx.provide('subprocess', { spawn() { assert.fail('Registration spawned an Antigravity process') } })
    ctx.provide('tools', { register: tool => register(tools, tool) })
    ctx.provide('systemPrompt', { context() {}, getContextOrder() { return 1 } })
    ctx.provide('subagents', {
      registerProvider: provider => register(providers, provider),
      resolveMaxDepth() { return undefined },
      getProvider: name => providers.get(name),
      async startActivation(task) { tasks.push(task); return { name: 'review' } },
    })
    const initial = ctx.plugin(component, {})
    await initial.inertia
    assert.equal(providers.size, 0)
    await initial.dispose()
    const single = ctx.plugin(component, { singleUser: true })
    await single.inertia
    const timeout = setTimeout(() => standalone.reject(new Error('Standalone delegation tool did not mount')), 5000)
    try { await standalone.promise } finally { clearTimeout(timeout) }
    assert.deepEqual([...providers.keys()], [providerId])
    assert.deepEqual([...tools.keys()].sort(), ['antigravity_usage', 'subagent_antigravity'])
    const parent = { options: {}, model: { current: () => ({ provider: 'fixture', model: 'parent-model' }) } }
    const signal = new AbortController().signal
    const args = { name: 'review', description: 'Review the sample', prompt: 'Inspect the sample.' }
    await tools.get('subagent_antigravity').execute(args, { agent: parent, signal })
    // The official OAR tool looks up the registered DSH provider from its alias.
    const bridge = ctx.plugin(oarTool, { providers: { codex: 'oar-codex', claude: 'oar-claude', antigravity: providerId } })
    await bridge.inertia
    const tool = tools.get('subagent_oar')
    assert.deepEqual(tool.parameters.properties.runtime.enum, ['codex', 'claude', 'antigravity'])
    assert.deepEqual(await tool.execute({ ...args, runtime: 'antigravity' }, { agent: parent, signal }), { kind: 'activation', name: 'review' })
    assert.equal(tasks.length, 2)
    for (const task of tasks) {
      assert.equal(task.provider, providerId)
      assert.equal(task.delivery, 'parent')
      assert.strictEqual(task.parent, parent)
      assert.deepEqual(task.prompt, [{ type: 'text', text: args.prompt }])
    }
    await bridge.dispose()
    await single.dispose()
    assert.equal(providers.size, 0)
    assert(!tools.has('subagent_antigravity'))
    const onlyOar = ctx.plugin(component, { singleUser: true, standaloneTool: false })
    await onlyOar.inertia
    assert(providers.has(providerId))
    assert(tools.has('antigravity_usage'))
    assert(!tools.has('subagent_antigravity'))
    await onlyOar.dispose()
  } finally { await ctx.fiber.dispose() }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
