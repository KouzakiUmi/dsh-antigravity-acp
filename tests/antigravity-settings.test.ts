import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { AntigravitySettingsRemote, ANTIGRAVITY_SETTINGS_INVOCATIONS } from '../src/antigravity/settings-remote.js'

async function fixture() {
  const ctx = new Context()
  const module = 'dsh-google-one/antigravity'
  const id = 'google-one-antigravity'
  const entry = { id: 'include:' + id, disabled: true, options: { id, name: module, config: { extra: 'preserved' } as Record<string, unknown> } }
  const row = { moduleName: module, entryId: entry.id, patchId: id, readOnlyReason: undefined as string | undefined, enabled: false }
  const editor = {
    entries: vi.fn(() => [entry]),
    editRow: vi.fn(async (target: typeof entry, change: (raw: Record<string, unknown>) => Record<string, unknown>) => {
      target.options.config = change(target.options.config)
    }),
  }
  const manager = {
    listPlugins: vi.fn(async () => [row]),
    setPluginEnabled: vi.fn(async (_id: string, enabled: boolean) => {
      row.enabled = enabled
      entry.disabled = !enabled
      return { application: 'applied' }
    }),
  }
  const settings = { writable: true }
  ctx.provide('settings', settings)
  ctx.provide('configEditor', editor)
  ctx.provide('pluginManager', manager)
  await ctx.plugin(AntigravitySettingsRemote).inertia
  const remote = (kind?: string) => (kind ? ctx.extend({ invocation: { peer: { principal: { kind } } } }) : ctx)
    .get('agyAntigravity') as AntigravitySettingsRemote
  return { ctx, editor, manager, settings, entry, row, remote }
}

describe('ACP component settings through Cordis caller scopes', () => {
  it('requires the Host owner even for a read and never opens profile services for a guest', async () => {
    const { ctx, remote, editor, manager } = await fixture()
    try {
      for (const caller of [undefined, 'guest', 'agent']) {
        const service = remote(caller)
        expect(await service.read()).toEqual({ status: 'readonly', writable: false })
        expect(await service.setEnabled({ enabled: true })).toEqual({ status: 'readonly', writable: false })
        expect(await service.save({})).toEqual({ status: 'readonly', writable: false })
      }
      expect(editor.entries).not.toHaveBeenCalled()
      expect(manager.listPlugins).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('honors both profile writability and the official manager’s exact patch identity and refusal', async () => {
    const { ctx, remote, editor, manager, row, settings } = await fixture()
    try {
      const service = remote('owner')
      const initial = await service.read()
      expect(initial.config).toEqual({ executable: '', singleUser: false, standaloneTool: true })
      const request = { revision: initial.revision, config: { ...initial.config, singleUser: true } }
      settings.writable = false
      expect(await service.save(request)).toMatchObject({ status: 'readonly', writable: false, config: initial.config })
      settings.writable = true
      row.readOnlyReason = 'unaddressable'
      expect((await service.setEnabled({ revision: initial.revision, enabled: true })).status).toBe('readonly')
      row.readOnlyReason = undefined
      row.patchId = 'another-component'
      expect((await service.save(request)).status).toBe('readonly')
      row.moduleName = 'another-module'
      expect(await service.read()).toEqual({ status: 'missing', writable: false })
      expect(editor.editRow).not.toHaveBeenCalled()
      expect(manager.setPluginEnabled).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('saves ordinary fields while off, preserves other raw config, rejects stale and concurrent writes', async () => {
    const { ctx, remote, editor, entry } = await fixture()
    try {
      const service = remote('owner')
      const initial = await service.read()
      const request = { revision: initial.revision, config: { ...initial.config, singleUser: true } }
      const [saved, stale] = await Promise.all([service.save(request), service.save(request)])
      expect(saved).toMatchObject({ status: 'ok', enabled: false, config: request.config })
      expect(entry.options.config).toEqual({ extra: 'preserved', singleUser: true })
      expect(stale).toEqual({ ...saved, status: 'conflict' })
      editor.editRow.mockImplementationOnce(async (target, change) => {
        target.options.config.standaloneTool = false
        change(target.options.config)
      })
      const conflict = await service.save({ revision: saved.revision, config: { ...saved.config, singleUser: false } })
      expect(conflict).toMatchObject({ status: 'conflict', config: { standaloneTool: false, singleUser: true } })
    } finally { await ctx.fiber.dispose() }
  })

  it('requires explicit single-user consent, disallows malformed writes, and returns the actual post-operation state', async () => {
    const { ctx, remote, editor, manager, row } = await fixture()
    try {
      const service = remote('owner')
      const initial = await service.read()
      expect((await service.setEnabled({ revision: initial.revision, enabled: true })).status).toBe('invalid')
      for (const config of [{ ...initial.config, executable: 'relative.exe' }, { ...initial.config, executable: 'bad\npath' },
        { ...initial.config, rowId: 'other' }, { executable: '', singleUser: true }]) {
        expect((await service.save({ revision: initial.revision, config })).status).toBe('invalid')
      }
      expect(editor.editRow).not.toHaveBeenCalled()
      expect(manager.setPluginEnabled).not.toHaveBeenCalled()
      const saved = await service.save({ revision: initial.revision, config: { ...initial.config, singleUser: true } })
      manager.setPluginEnabled.mockResolvedValueOnce({ application: 'restart-required' })
      const pending = await service.setEnabled({ revision: saved.revision, enabled: true })
      expect(pending).toMatchObject({ status: 'restart-required', enabled: false, config: saved.config })
      expect(pending.revision).not.toBe(saved.revision)
      expect((await service.setEnabled({ revision: saved.revision, enabled: false })).status).toBe('conflict')
      manager.setPluginEnabled.mockImplementationOnce(async () => { row.enabled = true; return { application: 'failed' } })
      const failure = await service.setEnabled({ revision: pending.revision, enabled: false })
      expect(failure).toMatchObject({ status: 'error', enabled: true, config: saved.config })
      expect(manager.setPluginEnabled.mock.calls.at(-1)).toEqual([row.entryId, false])
    } finally { await ctx.fiber.dispose() }
  })

  it('registers only fixed settings operations and rejects extra config fields in the gateway codec', () => {
    expect(ANTIGRAVITY_SETTINGS_INVOCATIONS.map(x => x.method)).toEqual(['read', 'save', 'setEnabled'])
    const save = ANTIGRAVITY_SETTINGS_INVOCATIONS[1]!.parameters[0]!.codec!
    if (save.mode !== 'strict') throw new Error('Expected a strict request codec')
    expect(() => save.create().parse({ revision: 'a'.repeat(64), config: { executable: '', singleUser: true, standaloneTool: true, command: 'unrelated' } })).toThrow()
  })
})
