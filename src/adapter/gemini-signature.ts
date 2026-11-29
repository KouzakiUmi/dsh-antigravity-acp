/** Opaque Google token; keep it unchanged. The normal SSE frame itself is bounded. */
export const GEMINI_MAX_SIGNATURE_LENGTH = 2 * 1024 * 1024

export function safeGeminiSignature(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= GEMINI_MAX_SIGNATURE_LENGTH
    && !/[\u0000-\u001f\u007f]/u.test(value) ? value : undefined
}
