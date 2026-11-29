import { expect, it } from 'vitest'
import { migrateProfilePatch } from '../scripts/migrate-profile.mjs'

it('migrates selectors and exact package guards while preserving CRLF, BOM, comments and values', () => {
  const lines = [
    '# profile', '- id: llm-antigravity-acp', "  name: 'dsh-bundle-antigravity-host' # keep",
    '  config:', '    vertexEnabled: true', '    vertexProject: saved-project', '    aistudioCredentialRef: AISTUDIO_TEST',
    '- id: "llm-antigravity-acp"', '  disabled: false',
    '- insert:', '    - id: antigravity-colab', '      name: dsh-bundle-antigravity-host/colab',
    '- id: antigravity-vertex-ai-router', '  name: dsh-bundle-antigravity-host/vertex',
    '- id: unrelated', '  name: dsh-bundle-antigravity-host',
    '  config:', '    sample: |', '      - id: llm-antigravity-acp', '        name: dsh-bundle-antigravity-host', '',
  ]
  const before = '\uFEFF' + lines.join('\r\n')
  const expected = [...lines]
  expected[1] = '- id: google-one'
  expected[2] = "  name: 'dsh-google-one' # keep"
  expected[7] = '- id: "google-one"'
  expected[12] = '- id: google-one-vertex'
  expected[13] = '  name: dsh-google-one/vertex'
  const after = migrateProfilePatch(before)
  expect(after).toEqual({ text: '\uFEFF' + expected.join('\r\n'), changed: ['llm-antigravity-acp', 'llm-antigravity-acp', 'antigravity-vertex-ai-router'] })
  expect(migrateProfilePatch(after.text)).toEqual({ text: after.text, changed: [] })
  expect(() => migrateProfilePatch('bad: [')).toThrow()
})

it('renames current-package inserts and preserves standalone legacy and foreign module inserts', () => {
  const before = [
    '- insert:',
    '    - id: antigravity-aistudio-router',
    '      name: dsh-google-one/aistudio',
    '    - id: antigravity-colab',
    '      name: dsh-google-one/colab',
    '      disabled: true',
    '    - id: antigravity-colab',
    '      name: another-bundle/colab',
  ].join('\n')
  expect(migrateProfilePatch(before)).toEqual({
    text: before.replace('id: antigravity-aistudio-router', 'id: google-one-aistudio')
      .replace('id: antigravity-colab', 'id: google-one-colab'),
    changed: ['antigravity-aistudio-router', 'antigravity-colab'],
  })
})

it('refuses old/new or unguarded foreign conflicts instead of choosing a winning configuration', () => {
  expect(() => migrateProfilePatch('- id: antigravity-colab\n- id: google-one-colab\n')).toThrow('coexist')
  expect(() => migrateProfilePatch('- id: llm-antigravity-acp\n  name: unrelated\n- id: llm-antigravity-acp\n')).toThrow('ambiguous')
})
