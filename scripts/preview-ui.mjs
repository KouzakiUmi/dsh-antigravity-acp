/** 离线视觉夹具：从真实 client 组件生成模拟数据的静态 HTML；无登录/联网/宿主访问。 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { settings, aistudioSettings, vertexSettings, injectedStyles } from './preview-kit.mjs'

const shell = (body) => '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>Antigravity · 离线预览</title>'
  + '<style>*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#141820;color:#e6e9ef;color-scheme:dark;--dsh-surface:#20252e;--dsh-text:#e6e9ef}'
  + '.settings-scroll{height:100vh;overflow:auto;background:var(--dsh-surface);max-width:720px;margin:auto}'
  + 'button,input,select,textarea{font:inherit;background:transparent;color:inherit}'
  + 'input,select,textarea{border:1px solid #8885;border-radius:8px;padding:9px}'
  + '.notice{height:44px;padding:10px 16px;font-size:12px;color:#9aa4b2}'
  + 'body.light{background:#f6f7f9;color:#222936;color-scheme:light;--dsh-surface:#fff;--dsh-text:#222936}'
  + injectedStyles + '</style>'
  + '<body data-ds-dark-theme=""><div class="notice">离线模拟 · 按钮不执行真实操作 · 数据为虚构</div>'
  + '<main class="settings-scroll">' + body + '</main></body></html>'

const out = new URL('../.local-preview/', import.meta.url)
mkdirSync(out, { recursive: true })
writeFileSync(new URL('settings-models.html', out), shell(settings))
writeFileSync(new URL('settings-aistudio.html', out), shell(aistudioSettings))
writeFileSync(new URL('settings-vertex.html', out), shell(vertexSettings))
writeFileSync(new URL('settings-vertex-light.html', out),
  shell(vertexSettings).replace('<body data-ds-dark-theme="">', '<body class="light" data-ds-dark-theme="false">'))