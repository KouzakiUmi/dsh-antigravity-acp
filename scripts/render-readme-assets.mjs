/** Generate offline, interactive screenshot inputs; a renderer may consume the manifest. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { previewPage, writePreviewRuntime } from './preview-kit.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const work = join(root, '.local-preview', 'render')
const runtime = join(work, 'runtime')
writePreviewRuntime(runtime)
const manifest = []
function shot(name, options, width, height, output) {
  const html = join(work, name + '.html')
  writeFileSync(html, previewPage(options))
  manifest.push({ html, width, height, out: output })
}
for (const theme of ['light', 'dark']) {
  const cards = ['aistudio', 'vertex'].map(tab => ({ tab, scenario: 'ready' }))
  shot('settings-' + theme, { theme }, 680, 1560, join(work, 'screenshots', 'settings-' + theme + '.png'))
  shot('antigravity-' + theme, { theme, cards: [{ tab: 'antigravity', scenario: 'fresh' }] }, 680, 880,
    join(work, 'screenshots', 'antigravity-' + theme + '.png'))
  shot('features-' + theme, { theme, comparison: true, cards }, 1200, 1000, join(work, 'readme', 'features-' + theme + '.png'))
}
for (const folder of ['screenshots', 'readme']) mkdirSync(join(work, folder), { recursive: true })
writeFileSync(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2))
console.log('Screenshot inputs: .local-preview/render/manifest.json')
