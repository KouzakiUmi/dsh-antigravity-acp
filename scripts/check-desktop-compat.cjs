// Run with the installed Desktop Electron in Node mode after building the bundle.
// No Profile is loaded, no subprocess is spawned, and no generation is requested.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { registerHooks } = require('node:module')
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
  const { createRuntimeResolution, evaluatePluginCompatibility, getDshRuntimeVersion } = await import(host('@deepseek-ai/dsh-app-boot'))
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
  const [{ Context }, { default: Llm, LlmError }, { default: Typert }, bundle, studio, vertex, { llmError }] = await Promise.all([
    import(host('@deepseek-ai/cordis')),
    import(host('@deepseek-ai/dsh-llm')),
    import(host('@deepseek-ai/dsh-typert-registry')),
    import(dist + 'index.js'),
    import(dist + 'aistudio/index.js'),
    import(dist + 'vertex/index.js'),
    import(dist + 'runtime/llm-error.js'),
  ])
  const colab = await import('dsh-google-one/colab')
  const colabPatch = fs.readFileSync(path.join(rootDir, 'cordis.patch.yml'), 'utf8')
  for (const name of ['dsh-credentials', 'dsh-llm', 'dsh-typert-protocol']) {
    assert(coreImports.has(`@deepseek-ai/${name}`), `${name} was not exercised as a host import`)
  }
  assert.match(colabPatch, /- id: antigravity-colab\s+name: dsh-google-one\/colab\s+disabled: true\s+inject: \[tools, subprocess\]/)
  assert.equal(colab.name, 'antigravity-colab')
  const scratch = fs.mkdtempDisposableSync(path.join(fs.realpathSync(tmpdir()), 'dsh-agy-compat-'))
  // The probe never loads the user's profile.
  process.env.DSH_HOME = path.join(scratch.path, 'profile')
  process.env.AGY_ACP_HOME = path.join(scratch.path, 'install')
  // Prevent any library fallback from discovering the user's credentials.
  process.env.USERPROFILE = process.env.HOME = path.join(scratch.path, 'home')
  const ctx = new Context()
  const typertFiber = ctx.plugin(Typert)
  const llmFiber = ctx.plugin(Llm)
  ctx.provide('subprocess', { spawn() { assert.fail('Unexpected subprocess') } })
  // Start with both API routes disabled; update through the same event as the Loader.
  const config = { vertexProject: 'fixture-project', vertexLocation: 'global', vertexModels: ['gemini-4-hydrogen'] }
  let hostFiber, studioFiber, vertexFiber
  try {
    await Promise.all([typertFiber.inertia, llmFiber.inertia])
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
    assert.equal(typeof ctx.get('agyAistudio')?.keyStatus, 'function')
    assert.equal((await vertexService.quotas({ scope: { project: 'another-fixture', location: 'global' } })).status, 'error')
    assert.equal((await vertexService.models(vertexScope)).status, 'error')

    config.vertexEnabled = true
    config.aistudioEnabled = true
    ctx.emit('loader/volatile-update', [['vertexEnabled'], ['aistudioEnabled']])
    assert.deepEqual(new Set(providers()), new Set(['aistudio', 'vertex-ai']))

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
    console.log(`PASS: ${readManifest(installDir).version} / DSH ${readManifest(path.join(modules, '@deepseek-ai/dsh')).version}, peers, LLM routes, Colab export, Typert registration and cleanup, custom failures`)
  } finally {
    try {
      await vertexFiber?.dispose()
      await studioFiber?.dispose()
      await hostFiber?.dispose()
      await llmFiber.dispose()
      await typertFiber.dispose()
    } finally {
      scratch.remove()
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
