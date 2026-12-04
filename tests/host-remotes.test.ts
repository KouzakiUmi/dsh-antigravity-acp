import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import * as main from '../src/index.js'

it('registers all settings descriptors together on the production host entry', async () => {
  const ctx = new Context()
  const unregister = vi.fn(async () => {})
  const register = vi.fn((_contribution: { package: string; face: string; invocations: readonly { namespace: string; method: string }[] }) => unregister)
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(scope => { scope.provide('typert' as never, { register } as never) })
    const host = await ctx.plugin(main, {})
    await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
    const [contribution] = register.mock.calls[0]!
    expect(contribution.package).toBe('dsh-google-one')
    expect(contribution.face).toBe('host')
    expect(contribution.invocations.map(x => `${x.namespace}/${x.method}`).sort()).toEqual([
      'agyAistudio/keyStatus', 'agyAistudio/models', 'agyAistudio/setKey', 'agyAistudio/usage',
      'agyAntigravity/read', 'agyAntigravity/save', 'agyAntigravity/setEnabled',
      'agyVertex/authStatus', 'agyVertex/models', 'agyVertex/pricing', 'agyVertex/quotas', 'agyVertex/usage',
    ])
    await host.dispose()
    expect(unregister).toHaveBeenCalledOnce()
  } finally { await ctx.fiber.dispose() }
})
