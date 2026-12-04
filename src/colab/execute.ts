import { createHash, randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentStore, FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { imageName, IMAGE_OUTPUT, NOTEBOOK_INPUT, NOTEBOOK_OUTPUT, notebookParts, readArtifact, readNotebook, readWorkspaceFile, workspaceParts } from './notebook.js'
import { completeStdout, type CliResult } from './runner.js'

const CODE_LIMIT = 32 * 1024
export type ExecutionInput = { code: string } | { script: string; parts: string[] } | { notebook: string; parts: string[] }
export type ExecutionStatus = 'completed' | 'python-error' | 'unverified'
export type Artifacts = Record<string, FileAttachmentRef>
interface NotebookProbe { id: string; marker: string; userCells: number; signature: string }
interface NotebookOutcome { status: ExecutionStatus; failedCell?: number; errorType?: string }
const KNOWN_ERRORS = new Set(('AssertionError AttributeError BaseException BrokenPipeError ConnectionError EOFError FileExistsError FileNotFoundError FloatingPointError ImportError IndentationError IndexError InterruptedError IsADirectoryError KeyError KeyboardInterrupt MemoryError ModuleNotFoundError NameError NotADirectoryError NotImplementedError OSError OverflowError PermissionError RecursionError RuntimeError StopIteration SyntaxError SystemExit TimeoutError TypeError UnboundLocalError UnicodeDecodeError UnicodeEncodeError ValueError ZeroDivisionError').split(' '))
function errorType(name: unknown) { return typeof name === 'string' && KNOWN_ERRORS.has(name) ? name : 'PythonError' }

export function parseExecution(value: unknown): ExecutionInput {
  if (value && typeof value === 'object' && Reflect.ownKeys(value).length === 1) {
    if ('code' in value && typeof value.code === 'string' && Buffer.byteLength(value.code) <= CODE_LIMIT &&
        value.code.trim() && !value.code.includes('\0')) return { code: value.code }
    if ('script' in value && typeof value.script === 'string' && value.script.endsWith('.py')) {
      return { script: value.script, parts: workspaceParts(value.script) }
    }
    if ('notebook' in value && typeof value.notebook === 'string') {
      return { notebook: value.notebook, parts: notebookParts(value.notebook) }
    }
  }
  throw new Error('Provide exactly one input: inline Python, a workspace .py script (up to 32 KiB), or a workspace .ipynb.')
}

async function readScript(cwd: string | undefined, parts: string[], signal: AbortSignal) {
  try {
    const bytes = await readWorkspaceFile(cwd, parts, CODE_LIMIT, signal)
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (source.includes('\0') || !source.trim()) throw new Error()
    return source
  } catch {
    signal.throwIfAborted()
    throw new Error('Could not read a non-empty UTF-8 workspace Python script (up to 32 KiB, no symbolic or hard links).')
  }
}

export async function prepareExecution(input: ExecutionInput, dir: string, cwd: string | undefined, signal: AbortSignal):
Promise<{ stdin?: string; marker?: string; probe?: NotebookProbe }> {
  if (!('notebook' in input)) {
    // Compile inside the remote kernel (including syntax errors), preserving globals across calls.
    // A nonce lets us distinguish an observed completion from CLI exit 0 alone.
    const nonce = randomBytes(16).toString('hex')
    const marker = `__DSH_COLAB_${nonce}__`
    const builtin = `_dsh_b_${nonce}`
    const source = 'script' in input ? await readScript(cwd, input.parts, signal) : input.code
    const code = Buffer.from(source).toString('base64')
    const stdin = [
      `import builtins as ${builtin}`,
      'try:',
      `    ${builtin}.exec(${builtin}.compile(${builtin}.__import__('base64').b64decode('${code}').decode('utf-8'), '<colab_execute>', 'exec'), ${builtin}.globals())`,
      `except ${builtin}.BaseException as _dsh_e_${nonce}:`,
      `    ${builtin}.print('\\n${marker}error:' + ${builtin}.type(_dsh_e_${nonce}).__name__)`,
      '    raise',
      'else:',
      `    ${builtin}.print('\\n${marker}ok')`,
      'finally:',
      `    del ${builtin}`,
      '',
    ].join('\n')
    return { stdin, marker }
  }
  const data = JSON.parse(await readNotebook(cwd, input.parts, signal))
  if (!data.cells.some((cell: unknown) => object(cell) && cell.cell_type === 'code' && cellText(cell.source).trim())) {
    throw new Error('The workspace Notebook contains no non-empty code cells to execute.')
  }
  const nonce = randomBytes(16).toString('hex')
  const probe: NotebookProbe = { id: 'dsh-complete-' + nonce, marker: '__DSH_COMPLETE_' + nonce, userCells: data.cells.length,
    signature: notebookSignature(data.cells) }
  // The CLI saves output in a finally block, even after partial execution. It does
  // not record execution_count for silent cells. This final cell proves traversal
  // without altering the source or expression output of any user cell.
  data.cells.push({ cell_type: 'code', metadata: {}, id: probe.id, execution_count: null, outputs: [],
    source: `import builtins as _dsh_b_${nonce}\n_dsh_b_${nonce}.print('${probe.marker}')\ndel _dsh_b_${nonce}` })
  await writeFile(join(dir, NOTEBOOK_INPUT), JSON.stringify(data), { flag: 'wx', mode: 0o600, signal })
  return { probe }
}

export function pythonOutcome(result: CliResult, marker: string) {
  const suffix = new RegExp(`(?:^|\\r?\\n)${marker}(ok|error)(?::([^\\r\\n]{1,128}))?\\r?\\n?$`)
  const stdout = completeStdout(result)
  const captured = suffix.exec(stdout)
  const status: ExecutionStatus = captured?.[1] === 'ok' ? 'completed' : captured?.[1] === 'error' ? 'python-error' : 'unverified'
  return { status, stdout: stdout.replace(suffix, ''), ...(status === 'python-error' ? { errorType: errorType(captured?.[2]) } : {}) }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cellText(text: unknown): string {
  if (typeof text === 'string') return text
  return Array.isArray(text) && text.every(part => typeof part === 'string') ? text.join('') : ''
}

function notebookSignature(cells: Record<string, unknown>[]): string {
  return createHash('sha256').update(JSON.stringify(cells.map(cell => [cell.cell_type, cellText(cell.source)]))).digest('hex')
}

function inspectNotebook(data: Buffer, probe?: NotebookProbe): { outcome: NotebookOutcome; bytes: Buffer } {
  const nb: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
  if (!object(nb) || nb.nbformat !== 4 || !Array.isArray(nb.cells)) throw new Error('Invalid Notebook artifact.')
  const cells = nb.cells
  let completed = false
  let failed: NotebookOutcome | undefined
  const publishedCells = []
  for (const [index, cell] of cells.entries()) {
    if (!object(cell) || !['code', 'markdown', 'raw'].includes(String(cell.cell_type))) throw new Error('Invalid Notebook cell.')
    if (cell.cell_type === 'code') {
      if (!Array.isArray(cell.outputs)) throw new Error('Invalid Notebook outputs.')
      if (probe && (cell.id === probe.id || cellText(cell.source).includes(probe.marker))) {
        completed = index === probe.userCells && index === cells.length - 1 && cell.outputs.some((o: unknown) =>
          object(o) && o.output_type === 'stream' && o.name === 'stdout' && cellText(o.text).trim() === probe.marker)
        continue
      }
      const error = cell.outputs.find((o: unknown) => object(o) && o.output_type === 'error')
      if (error && !failed) failed = { status: 'python-error', failedCell: publishedCells.length + 1, errorType: errorType(error.ename) }
    }
    publishedCells.push(cell)
  }
  if (probe && notebookSignature(publishedCells) !== probe.signature) throw new Error('Colab output does not preserve the source Notebook cells.')
  const status = completed && publishedCells.length === probe?.userCells ? 'completed' : 'unverified'
  return { outcome: failed ?? { status }, bytes: probe ? Buffer.from(JSON.stringify({ ...nb, cells: publishedCells })) : data }
}

export async function* attachmentChunks(data: Uint8Array, signal: AbortSignal) {
  const size = 64 * 1024
  for (let offset = 0; offset < data.length; offset += size) {
    signal.throwIfAborted()
    yield data.subarray(offset, offset + size)
  }
}

export async function collectArtifacts(dir: string, notebook: boolean, attachments: Pick<AttachmentStore, 'saveFileStream'> | undefined, signal: AbortSignal,
  probe?: NotebookProbe) {
  const artifacts: Artifacts = {}
  let outcome: NotebookOutcome = { status: 'unverified' }
  let artifactIssue = false
  for (const filename of notebook ? [NOTEBOOK_OUTPUT, IMAGE_OUTPUT] : [IMAGE_OUTPUT]) {
    try {
      const isNotebook = filename === NOTEBOOK_OUTPUT
      let data = await readArtifact(dir, filename, signal)
      if (!data) { if (isNotebook) artifactIssue = true; continue }
      if (isNotebook) {
        const result = inspectNotebook(data, probe)
        data = result.bytes
        outcome = result.outcome
      }
      const name = isNotebook ? 'colab-output.ipynb' : imageName(data)
      signal.throwIfAborted()
      if (!attachments || !name) { artifactIssue = true; continue }
      artifacts[isNotebook ? 'notebook' : 'image'] = await attachments.saveFileStream({ data: attachmentChunks(data, signal), name, signal })
    } catch {
      signal.throwIfAborted()
      artifactIssue = true
    }
  }
  signal.throwIfAborted()
  return { artifacts: Object.values(artifacts), ...outcome, artifactIssue }
}
