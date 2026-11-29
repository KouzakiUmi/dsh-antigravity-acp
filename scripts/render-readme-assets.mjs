/**
 * 生成 README 功能预览与市场截图（主页横幅是手写的 assets/banner.svg，不由本脚本生成）。
 * 画面由当前 src/client.js 的真实组件渲染，数据为虚构；不登录、不联网、不是运行中的 DSH 截图。
 * 本脚本只生成静态 HTML 与截图清单（.local-preview/render/manifest.json），再用 Playwright 按清单截图（2x）。
 *   node scripts/render-readme-assets.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { settings, vertexSettings, injectedStyles } from './preview-kit.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = join(root, '.local-preview', 'render')
mkdirSync(work, { recursive: true })
mkdirSync(join(root, 'assets', 'readme'), { recursive: true })
mkdirSync(join(root, 'assets', 'screenshots'), { recursive: true })

const themes = {
  light: { surface: '#ffffff', text: '#222936', bg: '#f3f5f9', color: 'light' },
  dark: { surface: '#20252e', text: '#e6e9ef', bg: '#121720', color: 'dark' },
}
const baseCss = (theme) => `*{box-sizing:border-box}html,body{margin:0}body{--dsh-surface:${theme.surface};--dsh-text:${theme.text};color:${theme.text};color-scheme:${theme.color};font-family:'Segoe UI','Microsoft YaHei','PingFang SC','Noto Sans CJK SC',system-ui,sans-serif}*::-webkit-scrollbar{display:none}input,select{padding:9px;border:1px solid #8885;border-radius:8px;background:transparent;color:inherit}.card{border:1px solid #8883;border-radius:18px;background:var(--dsh-surface)}${injectedStyles}`

const manifest = []
function shot(name, html, width, height, out) {
  const file = join(work, name + '.html')
  writeFileSync(file, '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' + html + '</html>')
  manifest.push({ html: file, width, height, out })
}

const settingsPage = (themeName, body = settings) => {
  const t = themes[themeName]
  return `<style>${baseCss(t)}body{background:${t.bg};width:680px;padding:15px}</style><body><div class="card">${body}</div></body>`
}

// 1) 市场截图（可由 screenshots.json 引用）
shot('settings-dark', settingsPage('dark'), 680, 1560, join(root, 'assets/screenshots/settings-dark.png'))
shot('settings-light', settingsPage('light'), 680, 1560, join(root, 'assets/screenshots/settings-light.png'))

// 2) 功能预览：模型页 + Vertex 页（亮 / 暗各一张）
for (const themeName of ['light', 'dark']) {
  const t = themes[themeName]
  const html = `<style>${baseCss(t)}body{background:${t.bg};width:1200px;height:1000px;padding:28px;display:grid;grid-template-columns:1fr 1fr;gap:28px;overflow:hidden}
.col{min-width:0}.cap{font-size:13px;opacity:.65;margin:0 0 8px 4px}.clip{height:940px;overflow:hidden;position:relative}.clip:after{content:'';position:absolute;left:0;right:0;bottom:0;height:70px;background:linear-gradient(transparent,${t.bg})}</style>
<body><div class="col"><p class="cap">设置 → 模型</p><div class="clip"><div class="card">${settings}</div></div></div>
<div class="col"><p class="cap">设置 → Vertex AI</p><div class="clip"><div class="card">${vertexSettings}</div></div></div></body>`
  shot('features-' + themeName, html, 1200, 1000, join(root, `assets/readme/features-${themeName}.png`))
}

writeFileSync(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2))
console.log('已生成 ' + manifest.length + ' 个页面：.local-preview/render/manifest.json；用 Playwright 按清单以 deviceScaleFactor=2 截图')