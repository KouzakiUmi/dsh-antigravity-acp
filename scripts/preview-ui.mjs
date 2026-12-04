/** Generate interactive, offline settings pages from the production client bundle. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { previewPage, writePreviewRuntime } from './preview-kit.mjs'

const out = fileURLToPath(new URL('../.local-preview/', import.meta.url))
writePreviewRuntime(join(out, 'runtime'))
for (const [name, scenario, tab, theme] of [
  ['settings-aistudio', 'ready', 'aistudio', 'dark'],
  ['settings-models', 'ready', 'aistudio', 'dark'],
  ['settings-vertex', 'ready', 'vertex', 'dark'],
  ['settings-vertex-light', 'ready', 'vertex', 'light'],
  ['settings-first-run', 'fresh', 'aistudio', 'light'],
  ['settings-error', 'failure', 'aistudio', 'dark'],
  ['settings-antigravity', 'ready', 'antigravity', 'dark'],
  ['settings-antigravity-first-run', 'fresh', 'antigravity', 'light'],
  ['settings-antigravity-oar', 'oar', 'antigravity', 'dark'],
  ['settings-antigravity-readonly', 'readonly', 'antigravity', 'light'],
  ['settings-antigravity-guest', 'guest', 'antigravity', 'light'],
  ['settings-antigravity-missing', 'missing', 'antigravity', 'light'],
  ['settings-antigravity-unavailable', 'unavailable', 'antigravity', 'dark'],
]) {
  writeFileSync(join(out, name + '.html'), previewPage({ theme, cards: [{ scenario, tab }] }))
}
console.log('Interactive Google One settings previews are in .local-preview/.')
