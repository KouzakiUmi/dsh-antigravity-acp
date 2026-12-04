import { createHash, randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { attachmentChunks } from './execute.js'
import type { ColabToolContext } from './index.js'
import { ARTIFACT_LIMIT, readArtifact, readWorkspaceFile, workspaceParts } from './notebook.js'
import { ColabRunError, completeStdout, type CliRequest } from './runner.js'

const STAGED_INPUT = 'upload.bin'
const STAGED_OUTPUT = 'download.b64'
const ENCODED_LIMIT = 4 * Math.ceil(ARTIFACT_LIMIT / 3)
const LIST_LIMIT = 256
const PATH_FIELD = { type: 'string', description: 'POSIX path under /content; relative paths start at /content.' } as const
const NAME_FIELD = { type: 'string' } as const

function argumentsOf(input: unknown, keys: readonly string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Reflect.ownKeys(input).some(key => typeof key !== 'string' || !keys.includes(key))) {
    throw new Error('Unexpected Colab file arguments.')
  }
  return input as Record<string, unknown>
}

function visibleName(value: string): boolean {
  return value.length > 0 && value.length <= 255 && value !== '.' && value !== '..' &&
    /^[\p{L}\p{M}\p{N} _.,()@+-]+$/u.test(value) && !/^(?:Bearer|Basic)\s/i.test(value)
}

function remotePath(value: unknown, directory = false) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new Error('Provide a path under /content.')
  const path = value.startsWith('/') ? value : '/content/' + value
  const normalized = directory && path.endsWith('/') ? path.slice(0, -1) : path
  if (directory && normalized === '/content') return normalized
  if (!normalized.startsWith('/content/') || normalized.slice(9).split('/').some(part => !visibleName(part))) {
    throw new Error('Use a file or directory under /content with ordinary path components and no traversal.')
  }
  return normalized
}

// The 0.8.0 download subcommand buffers its entire response. Snapshot one bounded
// regular file in the kernel first. The generated ASCII snapshot also avoids
// transformations of text or Notebook files by the Jupyter Contents API.
const SNAPSHOT_PYTHON = `import base64, contextlib, hashlib, os, stat
def snapshot(source, target, tag, limit):
    with contextlib.ExitStack() as opened:
        dir_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        root = parent = os.open('/content', dir_flags)
        opened.callback(os.close, root)
        parts = source.removeprefix('/content/').split('/')
        try:
            for part in parts[:-1]:
                parent = os.open(part, dir_flags, dir_fd=parent)
                opened.callback(os.close, parent)
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            with os.fdopen(fd, 'rb') as original:
                initial = os.fstat(fd)
                if not stat.S_ISREG(initial.st_mode) or initial.st_size > limit:
                    raise ValueError("not a bounded regular file")
                data = original.read(limit + 1)
                final = os.fstat(fd)
                if len(data) > limit or len(data) != initial.st_size or (initial.st_mtime_ns, initial.st_ctime_ns) != (final.st_mtime_ns, final.st_ctime_ns):
                    raise ValueError("file changed")
        except (OSError, ValueError):
            print(tag, "rejected")
            return
        name = os.path.basename(target)
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root)
        try:
            with os.fdopen(fd, 'wb') as out:
                out.write(base64.b64encode(data))
            print(tag, len(data), hashlib.sha256(data).hexdigest())
        except BaseException:
            os.unlink(name, dir_fd=root)
            raise
`

function snapshotScript(path: string, target: string, tag: string) {
  // Only base64 data and plugin-generated constants enter the fixed program.
  const encoded = Buffer.from(path).toString('base64')
  const script = SNAPSHOT_PYTHON + `snapshot(base64.b64decode('${encoded}').decode('utf-8'), '${target}', '${tag}', ${ARTIFACT_LIMIT})`
  return `exec(${JSON.stringify(script)}, {})\n`
}

function cli(ctx: ColabToolContext, dir: string, signal: AbortSignal, args: string[], extras: Partial<Pick<CliRequest, 'stdin' | 'remoteExecution'>> = {}) {
  signal.throwIfAborted()
  return ctx.runner({ executable: ctx.executable, cwd: dir, args: ['--auth=adc', args[0]!, `--session=${ctx.session}`, ...args.slice(1)],
    budgetMs: 90_000, signal, ...extras })
}

async function fetchFile(ctx: ColabToolContext, dir: string, path: string, signal: AbortSignal) {
  const nonce = randomBytes(16).toString('hex')
  const tag = '__DSH_COLAB_FILE_' + nonce
  const snapshot = '/content/.dsh-transfer-' + nonce + '.b64'
  let prepared
  signal.throwIfAborted()
  try {
    prepared = await cli(ctx, dir, signal, ['exec', '--timeout=60'], {
      stdin: snapshotScript(path, snapshot, tag), remoteExecution: true,
    })
  } catch (error) {
    throw new ColabRunError('Could not confirm the remote snapshot operation. Check the Colab kernel and temporary path ' + snapshot + '.',
      error instanceof ColabRunError && error.retainTemp)
  }
  const stamp = completeStdout(prepared).trimEnd().split(/\r?\n/).at(-1)?.split(' ')
  if (stamp?.[0] === tag && stamp.length === 2 && stamp[1] === 'rejected') {
    throw new Error('Colab file must be a stable regular file of at most 8 MiB with no linked path components.')
  }
  if (!stamp || stamp.length !== 3 || stamp[0] !== tag || !/^\d{1,8}$/.test(stamp[1]!) ||
      Number(stamp[1]) > ARTIFACT_LIMIT || !/^[a-f0-9]{64}$/.test(stamp[2]!)) {
    throw new Error('Could not confirm a stable regular Colab file of at most 8 MiB. Check the kernel and temporary path ' + snapshot + '.')
  }
  let exitUnknown = false
  try {
    await cli(ctx, dir, signal, ['download', '--', snapshot, STAGED_OUTPUT])
    const encoded = await readArtifact(dir, STAGED_OUTPUT, signal, ENCODED_LIMIT)
    const size = Number(stamp[1])
    if (!encoded || encoded.length !== 4 * Math.ceil(size / 3)) throw new Error('Incomplete Colab file snapshot.')
    const data = Buffer.from(encoded.toString('ascii'), 'base64')
    if (data.length !== size || createHash('sha256').update(data).digest('hex') !== stamp[2]) {
      throw new Error('Colab file snapshot failed integrity verification.')
    }
    return data
  } catch (error) {
    exitUnknown = error instanceof ColabRunError && error.retainTemp
    if (exitUnknown) throw new ColabRunError('Colab download exit is unconfirmed. Check the temporary snapshot ' + snapshot + '.', true)
    throw error
  } finally {
    // Cancellation still permits cleaning up the snapshot covered by this approval.
    // Never race an unconfirmed CLI process for the same file.
    if (!exitUnknown) {
      try { await cli(ctx, dir, AbortSignal.timeout(15_000), ['rm', '--', snapshot]) }
      catch (error) { throw new ColabRunError('Could not confirm removal of the private remote snapshot ' + snapshot + '.',
        error instanceof ColabRunError && error.retainTemp) }
    }
  }
}

export function createFileTools(ctx: ColabToolContext): ToolDefinition[] {
  const upload: ToolDefinition = {
    name: 'colab_upload', description: 'Upload one explicitly named workspace file (at most 8 MiB) to a path under /content on the configured Colab session. The destination can be overwritten.',
    parameters: { type: 'object', properties: { workspacePath: NAME_FIELD, remotePath: PATH_FIELD }, required: ['workspacePath', 'remotePath'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { remotePath: NAME_FIELD, bytes: { type: 'integer' } }, required: ['remotePath', 'bytes'], additionalProperties: false },
      render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      ctx.requireSession()
      const input = argumentsOf(args, ['workspacePath', 'remotePath'])
      if (typeof input.workspacePath !== 'string' || /[\p{Cf}\p{Cc}]/u.test(input.workspacePath)) throw new Error('Provide a relative workspace file path.')
      const parts = workspaceParts(input.workspacePath)
      const path = remotePath(input.remotePath)
      return ctx.runExclusive(exec, async signal => {
        await ctx.approve(exec, upload.name, `Upload workspace file "${parts.join('/')}" to "${path}" in Colab session "${ctx.session}". An existing remote file at this path can be overwritten.`, signal)
        return ctx.withCli(signal, async dir => {
          let data: Buffer
          try { data = await readWorkspaceFile(exec.agent?.session.header.cwd, parts, ARTIFACT_LIMIT, signal) }
          catch { signal.throwIfAborted(); throw new Error('Could not read a stable single-link workspace file of at most 8 MiB.') }
          await writeFile(join(dir, STAGED_INPUT), data, { flag: 'wx', mode: 0o600, signal })
          signal.throwIfAborted()
          try {
            await cli(ctx, dir, signal, ['upload', '--', STAGED_INPUT, path])
            signal.throwIfAborted()
          } catch (error) {
            throw new ColabRunError('Colab upload could not be confirmed. The remote destination may have been written; inspect it before retrying.',
              error instanceof ColabRunError && error.retainTemp)
          }
          return { remotePath: path, bytes: data.length }
        })
      })
    },
  }
  const download: ToolDefinition = {
    name: 'colab_download', description: 'Fetch one explicitly named regular file under /content (up to 8 MiB) as a DSH attachment. Requires a working kernel for a bounded temporary snapshot.',
    parameters: { type: 'object', properties: { remotePath: PATH_FIELD }, required: ['remotePath'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { attachmentId: NAME_FIELD, name: NAME_FIELD, bytes: { type: 'integer' } },
      required: ['attachmentId', 'name', 'bytes'], additionalProperties: false },
      render: (_, value) => [{ type: 'file', attachment: value as unknown as FileAttachmentRef }] },
    async execute(args, exec) {
      ctx.requireSession()
      const path = remotePath(argumentsOf(args, ['remotePath']).remotePath)
      return ctx.runExclusive(exec, async signal => {
        await ctx.approve(exec, download.name, `Download "${path}" from Colab session "${ctx.session}" into this DSH conversation. A fixed kernel program snapshots this file (up to 8 MiB); the CLI downloads and removes that temporary copy. This can use compute units.`, signal)
        const store = ctx.attachments()
        if (!store) throw new Error('Downloading Colab files requires the DSH attachment service.')
        return ctx.withCli(signal, async dir => {
          const data = await fetchFile(ctx, dir, path, signal)
          signal.throwIfAborted()
          return store.saveFileStream({ data: attachmentChunks(data, signal), name: posix.basename(path), signal })
        })
      })
    },
  }
  const list: ToolDefinition = {
    name: 'colab_list_files', description: 'List up to 256 file and directory names in one directory under /content on the configured Colab session.',
    parameters: { type: 'object', properties: { remotePath: PATH_FIELD }, additionalProperties: false },
    output: { schema: { type: 'object', properties: { entries: { type: 'array', items: { type: 'object',
      properties: { name: NAME_FIELD, directory: { type: 'boolean' } }, required: ['name', 'directory'], additionalProperties: false } },
      truncated: { type: 'boolean' } }, required: ['entries', 'truncated'], additionalProperties: false },
      render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      ctx.requireSession()
      const input = argumentsOf(args, ['remotePath'])
      const path = remotePath(input.remotePath === undefined ? '/content' : input.remotePath, true)
      return ctx.runExclusive(exec, async signal => {
        await ctx.approve(exec, list.name, `List the names in "${path}" in Colab session "${ctx.session}" and return them to this conversation.`, signal)
        return ctx.withCli(signal, async dir => {
          const result = await cli(ctx, dir, signal, ['ls', '--', path])
          const entries: { name: string; directory: boolean }[] = []
          let truncated = result.truncated
          for (const line of completeStdout(result).split(/\r?\n/)) {
            if (!line) continue
            const directory = line.endsWith('/')
            const name = directory ? line.slice(0, -1) : line
            if (!visibleName(name) || entries.length >= LIST_LIMIT) { truncated = true; continue }
            entries.push({ name, directory })
          }
          return { entries, truncated }
        })
      })
    },
  }
  return [upload, download, list]
}
