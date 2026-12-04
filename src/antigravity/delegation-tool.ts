import type { Context } from '@deepseek-ai/cordis'
import * as delegationTool from '@deepseek-ai/dsh-tool-subagent'

export function mountDelegationTool(ctx: Context): void {
  ctx.plugin(delegationTool, {
    provider: 'google-one-antigravity',
    toolName: 'subagent_antigravity',
    maxDepth: 'provider-managed',
  })
}
