import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-user-approval'
import { resolveAgyExecutable } from './install.js'
import { createAntigravityProvider } from './runtime.js'
import { mountUsageTool } from './usage.js'

export const name = 'google-one-antigravity'
export const inject = ['subagents', 'subprocess']
export const Config = Schema.object({
  executable: Schema.string().default('').description('Absolute path to the official agy executable. Leave empty for automatic discovery and installation.'),
  singleUser: Schema.boolean().default(false).description('This DSH installation and its Antigravity CLI account are exclusively available to a single person.'),
  standaloneTool: Schema.boolean().default(true).description('Expose subagent_antigravity as a separate delegation tool. The provider remains available to OAR when this is off.'),
})
export type Config = ReturnType<typeof Config>

export function apply(ctx: Context, config: Config) {
  if (config.singleUser !== true) return
  const component = createAntigravityProvider(config, {
    subprocess: ctx.subprocess,
    resolveExecutable: resolveAgyExecutable,
    principalKind: () => ctx.invocation?.peer.principal.kind,
    approval: () => ctx.get('approval'),
  })
  ctx.effect(function* () {
    yield () => component.dispose()
    yield ctx.subagents.registerProvider(component.provider)
  }, 'Antigravity subagent lifecycle')
  ctx.inject(['tools'], async scope => {
    mountUsageTool(scope, config)
    if (config.standaloneTool !== false) {
      const { mountDelegationTool } = await import('./delegation-tool.js')
      if (scope.fiber.uid !== null) mountDelegationTool(scope)
    }
  })
}
