export const GEMINI_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const
export type GeminiLevel = typeof GEMINI_LEVELS[number]

/**
 * 思考参数的上游语义：Gemini 3.x 及以后收 `thinkingLevel` 枚举，
 * 2.5 及更早收 `thinkingBudget` 整数（token 上限）。
 */
export type GeminiThinking = 'level' | 'budget'

/**
 * 2.5 只给「最小 / 居中 / 最大」三档：三个值都取自官方文档的边界与默认值，
 * 不内插没有来源的预算；不选档位时仍由上游默认值决定。
 */
const GEMINI_25_EFFORTS = ['minimal', 'medium', 'high'] as const

/** 官方 thinkingBudget：2.5 Pro 128–32768（默认 8192，不可关闭）。 */
const GEMINI_25_PRO_BUDGETS = { minimal: 128, medium: 8192, high: 32768 } as const
/** 官方 thinkingBudget：2.5 Flash / Flash-Lite 512–24576（0 表示关闭思考）。 */
const GEMINI_25_FLASH_BUDGETS = { minimal: 512, medium: 8192, high: 24576 } as const

/** Exact public model families; aliases with unknown capabilities do not advertise extra controls. */
export function geminiControlSpec(wireModel: string, surface: 'developer' | 'vertex-v1' = 'developer') {
  const name = wireModel.replace(/^models\//, '').toLowerCase()
  const gemini4 = { contextWindow: 1_048_576, maxOutputTokens: 65_536, temperature: false,
    thinking: 'level' as const, budgets: undefined }
  if (name === 'gemini-4-hydrogen' || name === 'gemini-4-neon') {
    return { ...gemini4, efforts: (surface === 'vertex-v1' ? ['low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh']) as readonly GeminiLevel[], defaultEffort: 'high' as const }
  }
  if (name === 'gemini-4-argon') {
    return { ...gemini4, efforts: ['low', 'medium', 'high'] as readonly GeminiLevel[], defaultEffort: 'medium' as const }
  }
  if (surface === 'vertex-v1' && name === 'gemini-3.5-flash-lite') {
    return { contextWindow: 1_048_576, maxOutputTokens: 65_536, temperature: false,
      efforts: [] as readonly GeminiLevel[], defaultEffort: undefined, thinking: 'level' as const, budgets: undefined }
  }
  // 2.5 及更早：档位映射到整数 thinkingBudget，不选则不带该字段。
  if (name === 'gemini-2.5-pro') {
    return { contextWindow: undefined, maxOutputTokens: undefined, temperature: true,
      efforts: GEMINI_25_EFFORTS, defaultEffort: undefined, thinking: 'budget' as const, budgets: GEMINI_25_PRO_BUDGETS }
  }
  if (name === 'gemini-2.5-flash' || name === 'gemini-2.5-flash-lite') {
    return { contextWindow: undefined, maxOutputTokens: undefined, temperature: true,
      efforts: GEMINI_25_EFFORTS, defaultEffort: undefined, thinking: 'budget' as const, budgets: GEMINI_25_FLASH_BUDGETS }
  }
  // 3.x 的 thinking_level 是模型能力，两条 surface 共用同一张表。
  const levels = new Map<string, readonly [readonly GeminiLevel[], GeminiLevel]>([
    ['gemini-3.8-flash', [['low', 'medium', 'high'], 'medium']],
    ['gemini-3.6-flash', [['minimal', 'low', 'medium', 'high'], 'medium']],
    ['gemini-3.5-flash-lite', [['minimal', 'low', 'medium', 'high'], 'minimal']],
    ['gemini-3.1-pro-preview', [['low', 'medium', 'high'], 'high']],
    ['gemini-3-flash-preview', [['minimal', 'low', 'medium', 'high'], 'high']],
    ['gemini-3-pro-preview', [['low', 'high'], 'high']],
  ]).get(name)
  if (levels !== undefined) return { contextWindow: undefined, maxOutputTokens: undefined,
    efforts: levels[0], defaultEffort: levels[1], temperature: false, thinking: 'level' as const, budgets: undefined }
  return { contextWindow: undefined, maxOutputTokens: undefined,
    efforts: [] as readonly GeminiLevel[], defaultEffort: undefined, temperature: /^gemini-(?:1\.[05]|2\.[05])-/u.test(name),
    thinking: 'level' as const, budgets: undefined }
}