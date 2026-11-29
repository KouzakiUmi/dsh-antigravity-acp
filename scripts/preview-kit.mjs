/**
 * 离线预览夹具：生成设置页的静态 HTML 骨架。
 *
 * 这里**不渲染真实 client 组件**：组件的 hook 序号会随实现变化而漂移，硬编码
 * 夹具每次改组件都要重排（历史上已多次因此失效）。改为输出结构等价的静态骨架，
 * 用于检查布局与样式；真实组件行为由 tests/client-interaction.test.ts 覆盖。
 */
import { mkdirSync, writeFileSync } from 'node:fs'

const field = (label, value, hint) => `<label style="display:grid;gap:5px;font-size:13px"><span>${label}</span>`
  + `<input value="${value}" style="padding:9px;border:1px solid #8885;border-radius:8px;background:transparent;color:inherit">`
  + (hint ? `<span style="font-size:11.5px;opacity:.6">${hint}</span>` : '')
  + '</label>'

const section = (title, body) => `<section style="display:grid;gap:10px"><h3 style="margin:0;font-size:15px">${title}</h3>${body}</section>`

const modelRow = (name, id, enabled) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 2px;border-bottom:1px solid #8883">`
  + `<span style="font-size:14px">${name}<code style="opacity:.55;font-size:11px;margin-left:6px">${id}</code></span>`
  + `<input type="checkbox" ${enabled ? 'checked' : ''}></div>`

const settings = `<div style="padding:6px 2px 24px;display:flex;flex-direction:column;gap:14px;max-width:760px;margin:0 auto;line-height:1.5">
<header style="display:flex;align-items:center;justify-content:space-between;gap:12px">
  <h2 style="margin:0;font-size:20px;font-weight:700">Antigravity</h2>
  <span style="font-size:12px;opacity:.68">● 已就绪</span>
</header>
<div style="display:flex;gap:6px;font-size:13px;border-bottom:1px solid #8883;padding-bottom:6px">
  <span style="padding:4px 10px;border-radius:8px;background:#8881">连接</span>
  <span style="padding:4px 10px">模型</span><span style="padding:4px 10px">AI Studio</span>
  <span style="padding:4px 10px">Vertex AI</span><span style="padding:4px 10px">高级</span>
</div>
${section('网络与 CLI', field('出网代理', 'http://127.0.0.1:7890', 'AI Studio 与 Vertex AI 出网共用这里的代理设置；留空继承宿主代理环境。'))}
${section('模型', modelRow('Gemini Flash', 'gemini-3.8-flash', true) + modelRow('Claude Sonnet', 'claude-sonnet-5-5', false))}
</div>`

const vertexSettings = settings.replace('● 已就绪', '● 已就绪')
  .replace(/<div style="display:flex;gap:6px[\s\S]*?<\/div>/, `<div style="display:flex;gap:6px;font-size:13px;border-bottom:1px solid #8883;padding-bottom:6px">
  <span style="padding:4px 10px">连接</span><span style="padding:4px 10px">模型</span>
  <span style="padding:4px 10px">AI Studio</span>
  <span style="padding:4px 10px;border-radius:8px;background:#8881">Vertex AI</span><span style="padding:4px 10px">高级</span>
</div>`)
  .replace(/<section[\s\S]*?<\/section>/, section('Vertex AI',
    field('Google Cloud 项目', 'vertex-516117')
    + field('Vertex AI 区域', 'global')
    + field('服务账号密钥文件路径', '/root/vertex-sa-key.json', '留空走 ADC 查找链（GOOGLE_APPLICATION_CREDENTIALS → gcloud 默认 ADC → gcloud CLI）。')
    + section('Gemini 发布商模型 ID', modelRow('Gemini 4 Hydrogen', 'gemini-4-hydrogen', true) + modelRow('Gemini 2.5 Flash', 'gemini-2.5-flash', false))))

const aistudioSettings = settings.replace(/<div style="display:flex;gap:6px[\s\S]*?<\/div>/, `<div style="display:flex;gap:6px;font-size:13px;border-bottom:1px solid #8883;padding-bottom:6px">
  <span style="padding:4px 10px">连接</span><span style="padding:4px 10px">模型</span>
  <span style="padding:4px 10px;border-radius:8px;background:#8881">AI Studio</span>
  <span style="padding:4px 10px">Vertex AI</span><span style="padding:4px 10px">高级</span>
</div>`)
  .replace(/<section[\s\S]*?<\/section>/, section('AI Studio',
    field('API key 引用名', 'AISTUDIO_API_KEY', '环境变量名；真实值经宿主凭据接缝解析，不存入设置。')
    + section('Gemini 发布商模型 ID', modelRow('Gemini 3 Pro', 'aistudio-gemini-3-pro', true))))

export { settings, vertexSettings, aistudioSettings }
export const models = []
export const aistudioModels = []
export const injectedStyles = ''
export const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
export const render = () => ''