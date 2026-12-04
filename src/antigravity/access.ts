import type { Agent } from '@deepseek-ai/dsh-agent'

/** A DSH Agent is not an OS account. Only the deployment owner can attest that
 * the CLI login environment is dedicated to one person. Refuse visible guest
 * input as well: a delayed tool call often has no live RPC invocation. */
export function assertSingleUser(config: { singleUser?: boolean }, parent: Agent | undefined, principalKind?: string): void {
  if (config.singleUser !== true || !parent || (principalKind !== undefined && principalKind !== 'owner')) {
    throw new Error('Antigravity requires an explicitly single-user DSH installation and a local owner task.')
  }
  const visited = new Set<Agent['id']>()
  let current = parent
  while (true) {
    if (visited.has(current.id)) throw new Error('Antigravity could not verify the parent session lineage.')
    visited.add(current.id)
    for (const message of current.session.deriveMessages()) {
      if (message.role === 'user' && 'principal' in message.source && message.source.principal !== undefined) {
        throw new Error('This session contains input from another DSH principal. Use a dedicated owner session.')
      }
    }
    const creator = current.session.header.parentSession
    if (!creator) return
    const ancestor = parent.ctx.get('agents')?.get(creator)
    if (!ancestor) throw new Error('Antigravity could not verify the owner of a parent session. Start from the owner session.')
    current = ancestor
  }
}
