import { constants } from 'node:fs'
import { copyFile, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

const oldPackage = 'dsh-bundle-antigravity-host'
const newPackage = 'dsh-google-one'
const components = new Map([
  ['llm-antigravity-acp', { id: 'google-one', suffix: '' }],
  ['antigravity-aistudio-router', { id: 'google-one-aistudio', suffix: '/aistudio' }],
  ['antigravity-vertex-ai-router', { id: 'google-one-vertex', suffix: '/vertex' }],
  ['antigravity-colab', { id: 'google-one-colab', suffix: '/colab' }],
])

function replaceScalar(text, node, replacement) {
  if (!isScalar(node) || !node.range || node.tag || node.anchor) throw new Error('Unsupported component matcher in Google One profile patch.')
  const [start, end] = node.range
  const raw = text.slice(start, end)
  const quote = raw === node.value ? '' : raw === "'" + node.value + "'" ? "'" : raw === '"' + node.value + '"' ? '"' : undefined
  if (quote === undefined) throw new Error('Unsupported quoting in Google One profile patch.')
  return { start, end, value: quote + replacement + quote }
}

/** Rewrite recognized row selectors only; do not reserialize arbitrary profile YAML. */
export function migrateProfilePatch(text) {
  const doc = parseDocument(text)
  if (doc.errors.length !== 0 || !isSeq(doc.contents)) throw new Error('Expected a valid Cordis profile patch list.')
  const rows = []
  function scan(list, inserted) {
    for (const node of list.items) {
      if (!isMap(node)) continue
      rows.push({ node, inserted })
      const nested = node.get('insert', true)
      if (isSeq(nested)) scan(nested, true)
    }
  }
  scan(doc.contents, false)
  const existingNew = new Set(rows.map(({ node }) => node.get('id')))
  const changes = []
  const changed = []
  const foreignOld = new Set(rows.flatMap(({ node }) => {
    const id = node.get('id')
    const spec = components.get(id)
    const name = node.get('name')
    return spec && typeof name === 'string' && name !== oldPackage + spec.suffix && name !== newPackage + spec.suffix ? [id] : []
  }))
  const insertedIds = new Set()
  for (const { node, inserted } of rows) {
    const id = node.get('id', true)
    if (!isScalar(id)) continue
    const spec = components.get(id.value)
    if (!spec) continue
    const name = node.get('name', true)
    const expected = newPackage + spec.suffix
    const former = oldPackage + spec.suffix
    if (inserted) {
      // An old-package insert is a separate installation, not a Google One overlay.
      if (!isScalar(name) || name.value !== expected) continue
      if (insertedIds.has(id.value)) throw new Error('Duplicate Google One inserts for ' + id.value + '.')
      insertedIds.add(id.value)
    } else if (node.has('name')) {
      if (!isScalar(name) || (name.value !== former && name.value !== expected)) continue
    } else if (foreignOld.has(id.value)) {
      throw new Error('An unguarded override for ' + id.value + ' is ambiguous; no migration written.')
    }
    if (existingNew.has(spec.id)) throw new Error('Old and new Google One entries coexist for ' + spec.id + '; resolve the conflict before migrating.')
    changes.push(replaceScalar(text, id, spec.id))
    if (!inserted && isScalar(name) && name.value === former) changes.push(replaceScalar(text, name, expected))
    changed.push(id.value)
  }
  let migrated = text
  for (const { start, end, value } of changes.sort((a, b) => b.start - a.start)) {
    migrated = migrated.slice(0, start) + value + migrated.slice(end)
  }
  return { text: migrated, changed }
}

async function main(args) {
  const file = args[0] ? resolve(args[0]) : ''
  const write = args[1] === '--write'
  if (!file || basename(file) !== 'cordis.patch.yml' || args.length > 2 || (args.length === 2 && !write)) {
    throw new Error('Usage: node migrate-profile.mjs <profile/cordis.patch.yml> [--write]')
  }
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 16 * 1024 * 1024) throw new Error('Expected a regular profile patch file.')
  const bytes = await readFile(file)
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const migrated = migrateProfilePatch(original)
  if (migrated.changed.length === 0) { console.log('No supported legacy Google One overrides found.'); return }
  console.log('Google One entries: ' + migrated.changed.join(', '))
  if (!write) { console.log('Preview only. To apply, close DSH and rerun with --write.'); return }
  const suffix = randomUUID()
  const backup = file + '.google-one-backup-' + suffix
  const tmp = file + '.google-one-new-' + suffix
  let staged = false
  try {
    await copyFile(file, backup, constants.COPYFILE_EXCL)
    await writeFile(tmp, migrated.text, { flag: 'wx', mode: info.mode & 0o777 })
    staged = true
    if (!bytes.equals(await readFile(file))) throw new Error('Profile changed during migration. Close DSH and retry.')
    await rename(tmp, file)
    staged = false
    console.log('Migrated. Backup: ' + backup)
  } finally {
    if (staged) await unlink(tmp).catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
