import { constants } from 'node:fs'
import { copyFile, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

const oldPackage = 'dsh-bundle-antigravity-host'
const newPackage = 'dsh-google-one'
const suffixById = new Map([
  ['llm-antigravity-acp', ''],
  ['antigravity-aistudio-router', '/aistudio'],
  ['antigravity-vertex-ai-router', '/vertex'],
  ['antigravity-colab', '/colab'],
])

/** Rewrite only the exact package guard on recognized Cordis list entries. */
export function migrateProfilePatch(text) {
  const doc = parseDocument(text)
  if (doc.errors.length !== 0 || !isSeq(doc.contents)) throw new Error('Expected a valid Cordis profile patch list.')
  const changes = []
  // A top-level overlay's name is a matcher. Do not rewrite inserted entry names,
  // unknown IDs, or YAML block strings that just look like profile settings.
  for (const item of doc.contents.items) {
    if (!isMap(item)) continue
    const id = item.get('id')
    const name = item.get('name', true)
    if (!suffixById.has(id) || !isScalar(name) || !name.range) continue
    const suffix = suffixById.get(id)
    const expected = oldPackage + suffix
    if (name.value !== expected) continue
    const [start, end] = name.range
    const raw = text.slice(start, end)
    const quote = raw === expected ? '' : raw === "'" + expected + "'" ? "'" : raw === '"' + expected + '"' ? '"' : undefined
    if (quote === undefined) throw new Error('Unsupported quoting on a legacy Google One entry.')
    changes.push({ id, start, end, value: quote + newPackage + suffix + quote })
  }
  let migrated = text
  for (const { start, end, value } of changes.toReversed()) migrated = migrated.slice(0, start) + value + migrated.slice(end)
  return { text: migrated, changed: changes.map(change => change.id) }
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
