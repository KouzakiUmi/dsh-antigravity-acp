import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
import type { AttachmentStore, FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import { collectArtifacts, parseExecution, prepareExecution, pythonOutcome } from './execute.js'
import { IMAGE_OUTPUT, NOTEBOOK_INPUT } from './notebook.js'
import { ColabRunError, completeStdout, createCliRunner, type CliRunner } from './runner.js'
import { parseUsage } from './usage.js'
import { createSessionTools, validSessionName } from './sessions.js'
import { createFileTools } from './files.js'

export const name = 'google-one-colab'
export const inject = ['tools', 'subprocess']
const EXECUTE = 'colab_execute'

export const Config = Schema.object({
  executable: Schema.string().default('').description('Absolute path to the installed Google Colab CLI 0.8.0. Leave empty to discover the installed CLI on the Host PATH.'),
  session: Schema.string().default('').description('The only Colab runtime name allowed for execution, file operations and approved lifecycle changes. Leave empty for account usage and discovery.'),
  executionTimeoutSeconds: Schema.natural().min(15).max(43_200).default(120).description('Maximum local wait for a Colab execution in seconds.'),
  idleTimeoutSeconds: Schema.natural().min(1).max(43_200).default(90).description('Maximum silence between Colab kernel messages during execution in seconds.'),
})
export type Config = Pick<ReturnType<typeof Config>, 'executable' | 'session'>
  & Partial<Pick<ReturnType<typeof Config>, 'executionTimeoutSeconds' | 'idleTimeoutSeconds'>>

export interface ToolServices {
  runner: CliRunner
  approval: () => Pick<ApprovalService, 'request'> | undefined
  attachments: () => Pick<AttachmentStore, 'saveFileStream'> | undefined
  onCleanupFailure?: () => void
}

export interface ColabToolContext {
  session: string
  executable: string
  runner: CliRunner
  attachments: ToolServices['attachments']
  requireSession(): void
  runExclusive<T>(exec: ToolRunContext, work: (signal: AbortSignal) => Promise<T>): Promise<T>
  withCli<T>(signal: AbortSignal, work: (dir: string) => Promise<T>): Promise<T>
  approve(exec: ToolRunContext, toolName: string, reason: string, signal: AbortSignal): Promise<void>
}

type JsonSchemaNode = ToolDefinition['output']['schema']
const NUMBER_OR_UNKNOWN: JsonSchemaNode = { oneOf: [{ type: 'number' }, { type: 'null' }] }
const USAGE_PARAMETERS = { type: 'object', properties: {}, additionalProperties: false } as const
const EXECUTE_PARAMETERS = {
  type: 'object', additionalProperties: false,
  properties: {
    code: { type: 'string', description: 'Inline Python source up to 32 KiB. Supply exactly one of code, script or notebook.' },
    script: { type: 'string', description: 'Workspace-relative .py file up to 32 KiB. Supply exactly one of code, script or notebook.' },
    notebook: { type: 'string', description: 'Workspace-relative v4 .ipynb file up to 2 MiB. Supply exactly one of code, script or notebook.' },
  },
} as const

const ARTIFACT_SCHEMA: JsonSchemaNode = {
  type: 'object', properties: { attachmentId: { type: 'string' }, name: { type: 'string' }, bytes: { type: 'integer' } },
  required: ['attachmentId', 'name', 'bytes'], additionalProperties: false,
}

export function createTools(config: Config, services: ToolServices) {
  // Snapshot trusted Host settings. Neither native nor nested calls have a runtime setting.
  const { executable, session, executionTimeoutSeconds = 120, idleTimeoutSeconds = 90 } = config
  const lifecycle = new AbortController()
  let active: Promise<unknown> | undefined
  let blocked = false

  function runExclusive<T>(exec: ToolRunContext, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (executable && (!isAbsolute(executable) || /[\x00-\x1f]|\.(?:cmd|bat|ps1)$/i.test(executable))) {
      return Promise.reject(new Error('Configure the absolute path to the installed Colab CLI executable, not a shell wrapper.'))
    }
    if (blocked) return Promise.reject(new Error('Colab local process exit was not confirmed. Check it before reloading the bundle.'))
    if (active) return Promise.reject(new Error('Another Colab tool call is in progress.'))
    const signal = AbortSignal.any([exec.signal, lifecycle.signal])
    const operation = Promise.resolve().then(() => { signal.throwIfAborted(); return work(signal) })
    active = operation
    return operation.finally(() => { active = undefined })
  }

  async function inPrivateDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'dsh-colab-'))
    let retain = false
    try { return await work(dir) }
    catch (error) {
      retain = error instanceof ColabRunError && error.retainTemp
      if (retain) blocked = true
      throw error
    } finally {
      if (!retain) {
        try { await rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }) }
        catch { services.onCleanupFailure?.() }
      }
    }
  }

  async function withCli<T>(signal: AbortSignal, work: (dir: string) => Promise<T>): Promise<T> {
    return inPrivateDir(async (dir) => {
      const version = await services.runner({ executable, cwd: dir, args: ['--auth=adc', 'version'], budgetMs: 8_000, signal })
      if (version.truncated || version.stdout.trim() !== 'Version: 0.8.0') throw new Error('This bundle requires Google Colab CLI 0.8.0.')
      signal.throwIfAborted()
      return work(dir)
    })
  }

  const usage: ToolDefinition = {
    name: 'colab_usage', description: 'Read Google Colab compute-unit balance, hourly usage rate and active assignment count for the configured CLI environment.',
    parameters: USAGE_PARAMETERS,
    output: {
      schema: { type: 'object', properties: { balanceCu: NUMBER_OR_UNKNOWN, rateCuPerHour: NUMBER_OR_UNKNOWN, activeAssignments: NUMBER_OR_UNKNOWN },
        required: ['balanceCu', 'rateCuPerHour', 'activeAssignments'], additionalProperties: false },
      render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Reflect.ownKeys(args).length) throw new Error('colab_usage takes no arguments.')
      return runExclusive(exec, (signal) => withCli(signal, async (dir) => {
        const result = await services.runner({ executable, cwd: dir, args: ['--auth=adc', 'usage'], budgetMs: 15_000, signal })
        return parseUsage(completeStdout(result))
      }))
    },
  }

  const execute: ToolDefinition = {
    name: EXECUTE,
    description: 'Run inline Python, a workspace .py script or a Notebook on the configured existing Colab runtime after DSH approval. Colab CLI records code and outputs in local history.',
    parameters: EXECUTE_PARAMETERS,
    output: {
      schema: { type: 'object', properties: {
        status: { type: 'string', enum: ['completed', 'python-error', 'unverified'] }, stdout: { type: 'string' },
        truncated: { type: 'boolean' }, artifactIssue: { type: 'boolean' }, artifacts: { type: 'array', items: ARTIFACT_SCHEMA },
        failedCell: { type: 'integer', description: 'One-based original Notebook cell position of the first observed Python error.' },
        errorType: { type: 'string', description: 'Known built-in Python exception class, or PythonError for custom or unavailable classes.' },
        cliExitCode: { type: 'integer', description: 'Non-zero CLI exit code when a validated output Notebook was recovered.' },
      }, required: ['status', 'stdout', 'truncated', 'artifactIssue', 'artifacts'], additionalProperties: false },
      render: (_, value) => {
        const { artifacts, ...summary } = value as unknown as { artifacts: FileAttachmentRef[]; status: string; stdout: string; truncated: boolean; artifactIssue: boolean }
        return [{ type: 'text', text: JSON.stringify(summary) }, ...artifacts.map((attachment) => ({ type: 'file' as const, attachment }))]
      },
    },
    async execute(args, exec) {
      if (!validSessionName(session)) throw new Error('Configure one existing named Colab session before using colab_execute.')
      if (!Number.isInteger(executionTimeoutSeconds) || executionTimeoutSeconds < 15 || executionTimeoutSeconds > 43_200 ||
        !Number.isInteger(idleTimeoutSeconds) || idleTimeoutSeconds < 1 || idleTimeoutSeconds > 43_200) throw new Error('Invalid Colab execution timeout settings.')
      const input = parseExecution(args)
      return runExclusive(exec, async (signal) => {
        const source = 'notebook' in input ? `workspace Notebook ${displayPath(input.notebook)}`
          : 'script' in input ? `workspace Python script ${displayPath(input.script)}` : 'inline Python source'
        await approve(services, exec, EXECUTE, `Run ${source} on existing Google Colab session "${session}". This can consume compute units. The official CLI stores code and outputs in local history.`, signal)
        const attachments = services.attachments()
        if ('notebook' in input && !attachments) throw new Error('The DSH attachment service is required for Notebook execution.')
        return withCli(signal, async (dir) => {
          const prepared = await prepareExecution(input, dir, exec.agent?.session.header.cwd, signal)
          const result = await services.runner({ executable, cwd: dir, stdin: prepared.stdin, budgetMs: executionTimeoutSeconds * 1000,
            signal, remoteExecution: true, collectAfterFailedExit: 'notebook' in input,
            args: ['--auth=adc', 'exec', `--session=${session}`, `--timeout=${Math.min(idleTimeoutSeconds, executionTimeoutSeconds)}`,
              `--output-image=${IMAGE_OUTPUT}`, ...('notebook' in input ? [`--file=${NOTEBOOK_INPUT}`] : [])] })
          const { artifacts, artifactIssue, ...notebook } = await collectArtifacts(dir, 'notebook' in input, attachments, signal, prepared.probe)
          if (result.exitCode) {
            if (!artifacts.some(file => file.name === 'colab-output.ipynb')) {
              throw new Error(`Colab CLI exited with code ${result.exitCode} without a recoverable Notebook. Check the configured runtime and ADC.`)
            }
            return { ...notebook, status: notebook.status === 'python-error' ? 'python-error' : 'unverified',
              stdout: '', truncated: result.truncated, cliExitCode: result.exitCode, artifacts, artifactIssue }
          }
          const outcome = prepared.marker ? pythonOutcome(result, prepared.marker) : { ...notebook, stdout: '' }
          return { ...outcome, stdout: safeStdout(outcome.stdout), artifacts, truncated: result.truncated, artifactIssue }
        })
      })
    },
  }

  const ctx: ColabToolContext = { executable, session, runner: services.runner, attachments: services.attachments, runExclusive, withCli,
    requireSession() { if (!validSessionName(session)) throw new Error('Set a valid named session in the Google Colab component configuration first.') },
    approve: (exec, toolName, reason, signal) => approve(services, exec, toolName, reason, signal),
  }
  const additional = [...createSessionTools(ctx), ...createFileTools(ctx)]
  return { usage, execute, additional, async dispose() {
    lifecycle.abort(new Error('Colab component unloaded.'))
    await active?.catch(() => { /* The invoking tool reports the failure. */ })
  } }
}

function safeStdout(value: string): string {
  // CLI diagnostics can contain runtime URLs, tokens and local file paths. The
  // Notebook attachment owns Notebook output; Python exposes only a bounded stdout tail.
  return value.split(/\r?\n/).filter((line) => !/^\s*\[(?:colab|Image saved to)/i.test(line))
    .join('\n').replace(/https?:\/\/\S+|\b(?:Bearer|Basic)\s+\S+|\b[\w-]*(?:token|secret|password|api[_-]?key|cookie|authorization)[\w-]*\s*[:=]\s*[^\n]+/gi, '[redacted]')
}

function displayPath(value: string): string {
  return JSON.stringify(value).replace(/[\p{Cf}\u2028\u2029]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`)
}

async function approve(services: ToolServices, exec: ToolRunContext, toolName: string, reason: string, signal: AbortSignal) {
  const approval = services.approval()
  if (!exec.agent || !approval) throw new Error('Colab execution needs DSH user approval; no approval channel is available.')
  const approvalSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
  const result = await approval.request({ agent: exec.agent, toolName, callId: exec.callId, reason, signal: approvalSignal })
  if (approvalSignal.aborted || result !== 'allowed-once' || !services.approval()) {
    throw new Error('Colab execution did not receive one-time DSH user approval.')
  }
}

export function apply(ctx: Context, config: Config) {
  const tools = createTools(config, {
    runner: createCliRunner(ctx.subprocess), approval: () => ctx.get('approval'), attachments: () => ctx.get('attachments'),
    onCleanupFailure: () => ctx.logger('colab').warn('Could not remove a private Colab working directory.'),
  })
  ctx.effect(function* () {
    yield ctx.tools.register(tools.usage)
    yield ctx.tools.register(tools.execute)
    for (const tool of tools.additional) yield ctx.tools.register(tool)
    yield () => tools.dispose()
  }, 'Colab tool lifecycle')
}
