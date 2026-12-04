import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const [report] = JSON.parse(readFileSync(0, 'utf8').trimStart())
assert.equal(report?.name, manifest.name)
assert.equal(report?.version, manifest.version)

const files = new Set(report.files.map(({ path }) => path))
const expected = new Set(['package.json', 'README.md', 'LICENSE', 'docs/antigravity.md', 'docs/colab.md', 'scripts/migrate-profile.mjs', manifest.main, manifest.types, manifest.dsh.bundle.patch])
const componentTitles = new Map([['.', 'Google One'], ['./aistudio', 'AI Studio'], ['./vertex', 'Vertex AI'], ['./colab', 'Google Colab'], ['./antigravity', 'Antigravity ACP']])
for (const [component, title] of componentTitles) {
  const localeExport = component + '/locale/*.json'
  const target = manifest.exports[localeExport]
  assert(target, 'Missing locale export for ' + component)
  for (const lang of ['en', 'zh']) {
    const path = target.replace('*', lang)
    const { meta } = JSON.parse(readFileSync(new URL('../' + path.replace(/^\.\//, ''), import.meta.url), 'utf8'))
    assert.equal(meta.title, title)
    assert.equal(typeof meta.description, 'string')
    assert(meta.description.trim())
  }
}
for (const [entry, target] of Object.entries(manifest.exports)) {
  if (entry.endsWith('/locale/*.json')) {
    for (const lang of ['en', 'zh']) expected.add(target.replace('*', lang))
  } else {
    expected.add(target)
  }
}
for (const name of expected) assert(files.has(name.replace(/^\.\//, '')), `${name} is missing from the npm package`)
for (const name of files) {
  assert(!name.split('/').some(part => part.startsWith('.') || part === 'node_modules'), `Unexpected packaged file: ${name}`)
  assert(/^(?:dist\/|docs\/|locale\/(?:aistudio\/|vertex\/|colab\/|antigravity\/)?(?:en|zh)\.json$|scripts\/migrate-profile\.mjs$|package\.json$|cordis\.patch\.yml$|README\.md$|LICENSE$)/.test(name), `Unexpected packaged file: ${name}`)
  if (name.startsWith('dist/') && name !== 'dist/client.js') {
    const source = /^dist\/([\w/-]+)\.(?:js(?:\.map)?|d\.ts)$/.exec(name)?.[1]
    assert(source && existsSync(new URL(`../src/${source}.ts`, import.meta.url)), `Stale build output: ${name}; build in a clean checkout`)
  }
}
assert(!Object.keys(manifest.dependencies).some(name => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')), 'DSH core modules must not be private dependencies')
console.log(`Verified ${report.name}@${report.version} (${files.size} files)`)
