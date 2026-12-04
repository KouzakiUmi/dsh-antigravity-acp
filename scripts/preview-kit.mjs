/** Offline DSH host for the production settings plugin. Only RPC data is simulated. */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { buildClientSource } from './client-bundle.mjs'

const require = createRequire(import.meta.url)
export function writePreviewRuntime(dir) {
  mkdirSync(dir, { recursive: true })
  for (const [pkg, file] of [['react', 'react.production.min.js'], ['react-dom', 'react-dom.production.min.js']]) {
    writeFileSync(join(dir, file), readFileSync(join(dirname(require.resolve(pkg)), 'umd', file)))
  }
  writeFileSync(join(dir, 'fixture.js'), '(' + installPreviewHost.toString() + ')()\n')
  writeFileSync(join(dir, 'plugin.js'), buildClientSource())
}

function installPreviewHost() {
  const query = new URLSearchParams(location.search)
  const language = query.get('lang') || document.documentElement.lang
  document.documentElement.lang = language
  if (['light', 'dark'].includes(query.get('theme'))) document.documentElement.dataset.theme = query.get('theme')
  const noop = () => {}
  const ids = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-2.5-flash']
  const labels = ['Gemini 4 Hydrogen', 'Gemini 4 Neon', 'Gemini 2.5 Flash']
  const catalog = ids.map((id, index) => ({ id: 'aistudio-' + id, name: labels[index], inputModalities: ['text'] }))
  const counts = { requests: 3, reportedRequests: 3, inputTokens: 640, outputTokens: 120, reasoningTokens: 20, totalTokens: 780 }
  const errorMessage = /^zh/.test(language) ? '模拟服务暂时不可用。' : 'Simulated service unavailable.'
  function attach(registration, container) {
    const scenario = query.get('scenario') || container.dataset.scenario
    const configured = scenario !== 'fresh'
    const fault = scenario === 'failure'
    let revision = 1
    const keyRefs = new Set(configured ? ['AISTUDIO_API_KEY'] : [])
    const settings = { aistudioCredentialRef: 'AISTUDIO_API_KEY', aistudioEnabled: configured,
      vertexEnabled: configured, vertexProject: configured ? 'demo-project' : '', vertexLocation: 'global',
      vertexAuthMode: 'auto', vertexModels: configured ? [ids[0]] : [], modelOverrides: {} }
    const listeners = new Set()
    const remote = {
      settings: {
        describe: async () => ({ writable: true, namespaces: [{ ns: 'google-one', revision, value: structuredClone(settings) }] }),
        mutate: async (ns, changes, expectedRevision) => {
          if (ns !== 'google-one' || expectedRevision !== revision) throw Error('Settings revision changed.')
          for (const { op, path, value } of changes) {
            if (op !== 'set' || path.length !== 1) throw Error('Unsupported fixture mutation.')
            settings[path[0]] = structuredClone(value)
          }
          revision++
          for (const listener of listeners) listener(ns)
          return { ok: true, value: undefined }
        },
      },
      llm: { listProviders: async () => [...(settings.aistudioEnabled ? [{ id: 'aistudio' }] : []), ...(settings.vertexEnabled ? [{ id: 'vertex-ai' }] : [])] },
      $on: (_event, fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      $mount: () => noop,
    }
    const hasKey = () => keyRefs.has(settings.aistudioCredentialRef)
    const ai = {
      keyStatus: async () => ({ status: 'ok', configured: hasKey(), writable: true, ...(hasKey() ? { source: 'store', masked: 'demo…1234' } : {}) }),
      setKey: async () => { keyRefs.add(settings.aistudioCredentialRef); return { status: 'ok' } },
      models: async () => fault ? { status: 'error', models: [], message: errorMessage }
        : { status: 'ok', models: hasKey() ? catalog : [] },
      usage: async () => !hasKey() ? { status: 'unconfigured' } : fault ? { status: 'error' }
        : { status: 'ok', pacificDay: '2026-12-05', since: '2026-12-05T00:00:00Z', minute: counts, today: counts, minuteTruncated: false,
          models: [{ model: ids[0], minute: counts, today: counts }] },
    }
    const vertex = {
      authStatus: async ({ verify }) => ({ mode: settings.vertexAuthMode, source: 'adc-file', project: settings.vertexProject, location: settings.vertexLocation,
        state: fault && verify ? 'error' : verify ? 'verified' : 'selected', ...(fault && verify ? { message: errorMessage } : {}) }),
      models: async () => fault ? { status: 'error', message: errorMessage } : { status: 'ok', ids },
      usage: async () => ({ status: 'ok', today: counts, models: [{ model: ids[0], today: counts }] }),
      quotas: async () => fault ? { status: 'error', message: errorMessage }
        : { status: 'ok', fetchedAt: '2026-12-05T00:00:00Z', metrics: [], usage: [] },
      pricing: async () => ({ status: 'ok', fetchedAt: '2026-12-05T00:00:00Z', models: {} }),
    }
    const acpWritable = !['readonly', 'guest', 'missing'].includes(scenario)
    let acpEnabled = configured
    let acpConfig = { singleUser: configured, standaloneTool: scenario !== 'oar',
      executable: configured ? '/opt/antigravity/agy' : '' }
    let acpRevision = 1
    const revisionTag = () => acpRevision.toString(16).padStart(64, '0')
    function acpSnapshot(status = acpWritable ? 'ok' : 'readonly') {
      if (scenario === 'missing') return { status: 'missing', writable: false }
      if (scenario === 'guest') return { status: 'readonly', writable: false }
      return { status, writable: acpWritable, enabled: acpEnabled, revision: revisionTag(), config: { ...acpConfig } }
    }
    function editAcp(revision, apply) {
      if (!acpWritable) return acpSnapshot('readonly')
      if (revision !== revisionTag()) return acpSnapshot('conflict')
      apply()
      acpRevision++
      return acpSnapshot()
    }
    const acp = {
      read: async () => acpSnapshot(),
      save: async ({ revision, config }) => editAcp(revision, () => { acpConfig = { ...config } }),
      setEnabled: async ({ revision, enabled }) => enabled && !acpConfig.singleUser ? acpSnapshot('invalid')
        : editAcp(revision, () => { acpEnabled = enabled }),
    }
    const locale = { getSnapshot: () => ({ active: language }), subscribe: () => noop }
    const ctx = { locale, remote, effect: fn => fn(), get: name => ({ 'remote.agyAistudio': ai, 'remote.agyVertex': vertex,
      'remote.agyAntigravity': scenario === 'unavailable' ? undefined : acp })[name],
      slots: { inject: (_name, mount) => mount(), register: (slot, Card) => {
        const requestedTab = query.get('tab') || container.dataset.tab
        const tab = ['aistudio', 'vertex', 'antigravity'].includes(requestedTab) ? requestedTab : 'aistudio'
        const observer = new MutationObserver(() => {
          const button = container.querySelector('[role="tab"][id$="-' + tab + '"]')
          if (button) {
            observer.disconnect()
            button.click()
          }
        })
        observer.observe(container, { childList: true, subtree: true })
        ReactDOM.createRoot(container).render(React.createElement(Card, slot.inject()))
        return noop
      } },
    }
    registration.factory(id => { if (id === 'react') return React; throw Error('Unexpected preview dependency: ' + id) }).apply(ctx)
  }
  window.__ModuleLoader__ = { load: registration => {
    for (const container of document.querySelectorAll('[data-preview-card]')) attach(registration, container)
  } }
}
export function previewPage({ theme = 'dark', language = 'zh-CN', cards = [{ scenario: 'ready', tab: 'aistudio' }], runtime = './runtime/', comparison = false } = {}) {
  const layout = comparison ? 'comparison' : 'single'
  return '<!doctype html><html lang="' + language + '" data-theme="' + theme + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\' file:; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; form-action \'none\'">'
    + '<title>Google One</title><style>*{box-sizing:border-box}html{font:14px/1.5 system-ui,sans-serif;color-scheme:dark;--dsh-surface:#20252e;--dsh-text:#e6e9ef;--canvas:#141820}'
    + 'html[data-theme=light]{color-scheme:light;--canvas:#f3f5f9;--dsh-surface:white;--dsh-text:#222936}body{margin:0;color:var(--dsh-text);background:var(--canvas)}'
    + 'button,input,select,textarea{font:inherit;color:inherit}.single{margin:auto;max-width:760px}.preview-card{min-width:0;background:var(--dsh-surface);padding:12px}.comparison{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;padding:20px}.comparison .preview-card{border-radius:14px}'
    + '@media(max-width:600px){.comparison{grid-template-columns:1fr}.preview-card{padding:8px}}</style></head><body><main class="' + layout + '">'
    + cards.map(({ scenario, tab }) => '<section class="preview-card" data-preview-card data-scenario="' + scenario + '" data-tab="' + tab + '"></section>').join('')
    + '</main>' + ['react.production.min.js','react-dom.production.min.js','fixture.js','plugin.js'].map(file => '<script src="' + runtime + file + '"></script>').join('')
    + '</body></html>\n'
}
