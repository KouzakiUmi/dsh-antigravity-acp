/**
 * 插件配置接口与 schemastery Schema。
 * schema 写法对准已安装 @deepseek-ai/schemastery 3.18.x 的实际导出。
 */
import Schema from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'
import {
  GEMINI_REASONING_EFFORTS, MAX_MODEL_CONTEXT_WINDOW, MAX_MODEL_OUTPUT_TOKENS,
  MAX_MODEL_STOP_LENGTH, MAX_MODEL_STOP_SEQUENCES, MAX_MODEL_TEMPERATURE,
} from './adapter/model-settings.js'
import type { GeminiReasoningEffort } from './adapter/model-settings.js'

export const VERTEX_AUTH_MODES = ['auto', 'service-account', 'environment', 'gcloud'] as const
export type VertexAuthMode = typeof VERTEX_AUTH_MODES[number]

/** 单个模型目录条目上的用户设置；键是 DSH 模型选择器里的模型 ID。 */
export interface ModelOverride {
  /** 是否出现在 DSH 模型选择器；省略等同启用。停用不删除目录条目，仍可被会话请求。 */
  enabled?: boolean
  /** 该模型的默认思考档位；未在 DSH 思考强度菜单选择时使用，省略按官方默认（medium）。 */
  effort?: 'low' | 'medium' | 'high'
  /** 显示名覆盖；省略用官方目录名称。 */
  name?: string
  /** 映射到官方模型 ID，原样写入请求，优先于家族 + 档位路由。 */
  target?: string
  /** 用户覆盖的上下文窗口（token）。 */
  contextWindow?: number
  /** 默认最大输出 token 数。 */
  maxTokens?: number
  temperature?: number
  stop?: string[]
  /** 图片输入能力配置；实际输入仍取决于路由的附件处理能力。 */
  supportsImage?: boolean
  /** 标准 Gemini 请求的默认思考档位，与路由的 effort 独立。 */
  reasoningEffort?: GeminiReasoningEffort
}

export interface AntigravityHostConfig {
  /**
   * 按模型 ID 的目录与生成设置，只作用于已登记的模型。
   */
  modelOverrides?: Record<string, ModelOverride>
  /**
   * 出网代理（如 http://127.0.0.1:7890）。留空继承宿主代理，宿主未配置才直连；
   * 填入后同时注入大小写两套 *_PROXY 与 NO_PROXY。aistudio / vertex 两条 API
   * 路由出网同样使用它。
   */
  proxyUrl?: string
  /**
   * 代理排除列表（逗号分隔）。localhost/127.0.0.1/::1 始终自动排除，
   * 因为 OAuth 回调与本地服务都在 loopback 上。
   */
  proxyBypass?: string
  /**
   * AI Studio 独立 provider 开关（默认关闭）：开启后本 bundle 的第三行组件
   * `google-one-aistudio` 注册 `aistudio` 路由，用 Gemini API key 直连
   * generativelanguage.googleapis.com；key 未配置时即使开关打开也不注册路由。
   */
  aistudioEnabled?: boolean
  /**
   * AI Studio API key 的凭据引用名（POSIX 环境变量名，默认 AISTUDIO_API_KEY）。
   * 设置只存引用名，真实值经宿主 credentials 接缝按操作解析，不进设置明文/日志。
   */
  aistudioCredentialRef?: string
  vertexEnabled?: boolean
  vertexProject?: string
  vertexLocation?: string
  vertexModels?: string[]
  /** Absent in older profiles. Preserve their explicit service-account selection. */
  vertexAuthMode?: VertexAuthMode
  /**
   * Vertex AI 服务账号密钥文件路径（JSON）。留空走 ADC 查找链
   * （GOOGLE_APPLICATION_CREDENTIALS → gcloud 默认 ADC 文件 → gcloud CLI）。
   * 路径只存字符串，密钥内容不进设置 / 日志。
   */
  vertexServiceAccountKey?: string
}

// 只有设置卡片自己拥有的字段是即时的；其余普通配置仍走宿主生命周期，
// 编辑它们等于改插件配置、由宿主重载插件。
export const LIVE_SETTING_KEYS = ['modelOverrides', 'proxyUrl', 'proxyBypass', 'aistudioEnabled', 'aistudioCredentialRef', 'vertexEnabled', 'vertexProject', 'vertexLocation', 'vertexModels', 'vertexAuthMode', 'vertexServiceAccountKey'] as const
export type LiveSettingKey = typeof LIVE_SETTING_KEYS[number]
export type AntigravityPluginConfig = Omit<AntigravityHostConfig, LiveSettingKey> & {
  [K in LiveSettingKey]?: AntigravityHostConfig[K] | Volatile<AntigravityHostConfig[K]>
}

function readSetting<T>(value: T | Volatile<T | undefined> | undefined): T | undefined {
  // 运行时拿到的配置快照是只读的，调用方只读取或捕获当前值。
  return typeof value === 'object' && value !== null && 'get' in value ? (value as Volatile<T | undefined>).get() as T | undefined : value as T | undefined
}

/** 保持引用为活引用；调用方可以展开这份视图来捕获一次操作的值。 */
export function liveHostConfig(config: AntigravityPluginConfig): AntigravityHostConfig {
  return {
    ...config,
    get modelOverrides() { return readSetting(config.modelOverrides) },
    get proxyUrl() { return readSetting(config.proxyUrl) },
    get proxyBypass() { return readSetting(config.proxyBypass) },
    get aistudioEnabled() { return readSetting(config.aistudioEnabled) },
    get aistudioCredentialRef() { return readSetting(config.aistudioCredentialRef) },
    get vertexEnabled() { return readSetting(config.vertexEnabled) },
    get vertexProject() { return readSetting(config.vertexProject) },
    get vertexLocation() { return readSetting(config.vertexLocation) },
    get vertexModels() { return readSetting(config.vertexModels) },
    get vertexAuthMode() { return readSetting(config.vertexAuthMode) },
    get vertexServiceAccountKey() { return readSetting(config.vertexServiceAccountKey) },
  }
}

/** 官方思考档位；与 model-settings.ts 的档位表一致。 */
export const MODEL_EFFORTS = ['low', 'medium', 'high'] as const

/**
 * modelOverrides 的 schema。
 *
 * TS2742 规避：`Schema.dict` 的推断类型引用 schemastery 依赖的 cosmokit
 * `Dict`；npm ci 在版本分叉时会把 cosmokit 嵌套进
 * `@deepseek-ai/schemastery/node_modules`，导出类型无法命名该路径（本机
 * 扁平提升才看不出来）。末尾的显式标注把 Config 的类型收敛到本包
 * `ModelOverride`，只经过可移植路径。
 */
const ModelOverrideSchema = Schema.object({
  enabled: Schema.boolean().description('是否出现在 DSH 模型选择器；未设置时使用对应路由的目录默认值'),
  effort: Schema.union(MODEL_EFFORTS).description('默认思考档位：low / medium / high'),
  name: Schema.string().description('显示名覆盖'),
  target: Schema.string().description('映射到的官方模型 ID，优先于家族 + 档位路由'),
  contextWindow: Schema.natural().min(2).max(MAX_MODEL_CONTEXT_WINDOW).description('上下文窗口覆盖值（token）'),
  maxTokens: Schema.natural().min(1).max(MAX_MODEL_OUTPUT_TOKENS).description('默认最大输出 token 数'),
  temperature: Schema.transform(Schema.number().min(0).max(MAX_MODEL_TEMPERATURE), value => {
    // Schemastery 的 min/max 不会拒绝 NaN；本字段也可由调用方用 JS 对象提供。
    if (Number.isNaN(value)) throw new TypeError('temperature 必须是有限数值')
    return value
  }, true).description('默认温度（0–2）'),
  // 外层 union 保持缺省；Schema.array 本身会为缺失的字段填入空数组。
  stop: Schema.union([Schema.array(Schema.string().max(MAX_MODEL_STOP_LENGTH).pattern(/\S/u).required()).max(MAX_MODEL_STOP_SEQUENCES)])
    .description('默认停止序列（最多 5 条，每条包含非空白字符）'),
  supportsImage: Schema.boolean().description('图片输入能力配置；实际输入取决于路由的附件处理能力'),
  reasoningEffort: Schema.union(GEMINI_REASONING_EFFORTS).description('标准 Gemini 请求的默认思考档位'),
})

export const Config = Schema.object({
  modelOverrides: Schema.dict(ModelOverrideSchema).default({}).volatile().description('按模型 ID 的目录与生成设置，只作用于已登记的模型') as Schema<
    Record<string, ModelOverride>,
    Record<string, ModelOverride>,
    'volatile-defined'
  >,
  proxyUrl: Schema.string().volatile().description('出网代理，如 http://127.0.0.1:7890（缺 scheme 按 http 处理）。留空继承宿主代理，宿主也未配置时才直连'),
  proxyBypass: Schema.string().volatile().description('代理排除列表，逗号分隔，如 example.internal,*.internal；不支持 CIDR。localhost/127.0.0.1/::1 始终自动排除'),
  aistudioEnabled: Schema.boolean().default(false).volatile().description('AI Studio 独立 provider（默认关闭）：开启后用 Gemini API key 直连 generativelanguage.googleapis.com，注册 aistudio 路由；key 未配置时不注册'),
  aistudioCredentialRef: Schema.string().default('AISTUDIO_API_KEY').volatile().description('AI Studio API key 的凭据引用名（环境变量名，默认 AISTUDIO_API_KEY）；真实值经宿主凭据接缝解析，设置只存引用名'),
  vertexEnabled: Schema.boolean().default(false).volatile().description('启用标准 Vertex AI 独立模型路由；使用 Google 应用默认凭据'),
  vertexProject: Schema.string().default('').volatile().description('Google Cloud 项目 ID 或编号，留空读取宿主环境变量'),
  vertexLocation: Schema.string().default('').volatile().description('模型区域，留空读取宿主环境变量，未配置时使用 global'),
  vertexModels: Schema.array(Schema.string()).default([]).volatile().description('Vertex AI 模型选择器中的 Gemini 发布商模型 ID，可从设置页拉取或手动添加'),
  vertexAuthMode: Schema.union(VERTEX_AUTH_MODES).volatile().description('Vertex AI 鉴权方式：自动、服务账号文件、环境变量凭据或 gcloud ADC'),
  vertexServiceAccountKey: Schema.string().default('').volatile().description('服务账号模式使用的 JSON 文件绝对路径，仅存路径'),
})
