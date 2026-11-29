import { expect, it } from 'vitest'
import { migrateProfilePatch } from '../scripts/migrate-profile.mjs'

it('migrates only legacy overlay guards without regenerating YAML', () => {
  const lines = [
    '# profile', '- id: llm-antigravity-acp', "  name: 'dsh-bundle-antigravity-host' # keep",
    '  config:', '    vertexEnabled: true', '    vertexProject: saved-project', '    aistudioCredentialRef: AISTUDIO_TEST',
    '- id: llm-antigravity-acp', '  disabled: false',
    '- insert:', '    - id: antigravity-colab', '      name: dsh-bundle-antigravity-host/colab',
    '- id: antigravity-vertex-ai-router', '  name: dsh-bundle-antigravity-host/vertex',
    '- id: unrelated', '  name: dsh-bundle-antigravity-host',
    '  config:', '    sample: |', '      - id: llm-antigravity-acp', '        name: dsh-bundle-antigravity-host', '',
  ]
  const before = '\uFEFF' + lines.join('\r\n')
  const expected = [...lines]
  expected[2] = "  name: 'dsh-google-one' # keep"
  expected[13] = '  name: dsh-google-one/vertex'
  const after = migrateProfilePatch(before)
  expect(after).toEqual({ text: '\uFEFF' + expected.join('\r\n'), changed: ['llm-antigravity-acp', 'antigravity-vertex-ai-router'] })
  expect(migrateProfilePatch(after.text)).toEqual({ text: after.text, changed: [] })
  expect(() => migrateProfilePatch('bad: [')).toThrow()
})
