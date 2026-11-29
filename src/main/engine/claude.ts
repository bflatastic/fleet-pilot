// Claude Code CLI integration: stream-json protocol, command line, and the child process.
// See docs/CLAUDE_CODE_INTEGRATION.md for why this mode is used.

import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import os from 'node:os'
import readline from 'node:readline'

import { planLabel, type UsageWindow } from '../../shared/model'

// ----- protocol ---------------------------------------------------------------------------

export type Block = { type: 'text'; text: string } | { type: 'thinking' } | { type: 'tool_use'; id: string; name: string; input: unknown }
export interface ToolResult {
  toolUseId: string
  content: string
  isError: boolean
}
export interface TurnResult {
  subtype: string
  isError: boolean
  result: string | null
  /** Cumulative for the running CLI process. */
  totalCostUsd: number
  inputTokens: number
  outputTokens: number
  numTurns: number
}
export interface PermissionRequest {
  requestId: string
  toolName: string
  input: unknown
  description: string | null
}

export type Incoming =
  | { kind: 'init'; sessionId: string; model: string }
  | { kind: 'assistant'; blocks: Block[]; subagent: boolean }
  | { kind: 'tool_results'; results: ToolResult[] }
  /** The CLI echoing a user message it has started on (`--replay-user-messages`). */
  | { kind: 'user_replay' }
  | { kind: 'result'; result: TurnResult }
  | { kind: 'permission'; request: PermissionRequest }
  | { kind: 'other_control'; requestId: string; subtype: string }
  /** The current list of background jobs (`run_in_background` commands), by description. */
  | { kind: 'background'; tasks: string[] }
  | { kind: 'status'; subtype: string; detail: string | null }
  /** Where the account stands against its plan's limits, by window (`seven_day`, `five_hour`…). */
  | Usage
  | { kind: 'other'; type: string }

/** `rejected`: Claude refused the request because a limit is used up; `resetsAt` says until when. */
export interface Usage {
  kind: 'usage'
  windows: Record<string, UsageWindow>
  rejected: boolean
  resetsAt: number | null
}

/** What Claude Code answers once a plan limit is used up ("You've hit your weekly limit · resets Mon 12:00am"). */
export const LIMIT_TEXT = /\bhit your (\w+ )?limit\b|usage limit reached/i

type J = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' ? v : 0)

/** tool_result content is a string or a list of content blocks. */
function contentText(v: unknown): string {
  if (typeof v === 'string') return v
  if (!Array.isArray(v)) return ''
  return v
    .map((b: J) => (b?.type === 'text' ? str(b.text) : b?.type ? `[${b.type}]` : null))
    .filter((x) => x != null)
    .join('\n')
}

/** Parses one stdout line. Throws on invalid JSON. Unknown shapes become `other`. */
export function parseLine(line: string): Incoming {
  const v = JSON.parse(line) as J
  const type = str(v.type)
  switch (type) {
    case 'system': {
      const subtype = str(v.subtype)
      if (subtype === 'init') return { kind: 'init', sessionId: str(v.session_id), model: str(v.model) }
      if (subtype === 'background_tasks_changed') {
        const tasks = (Array.isArray(v.tasks) ? v.tasks : []) as J[]
        return { kind: 'background', tasks: tasks.map((t) => str(t.description) || str(t.task_type) || 'background task') }
      }
      const detail = [v.status_detail, v.detail, v.message].find((x) => typeof x === 'string') as string | undefined
      return { kind: 'status', subtype, detail: detail ?? null }
    }
    case 'assistant': {
      const content = ((v.message as J)?.content ?? []) as J[]
      const blocks: Block[] = []
      for (const b of Array.isArray(content) ? content : []) {
        if (b.type === 'text') blocks.push({ type: 'text', text: str(b.text) })
        else if (b.type === 'thinking') blocks.push({ type: 'thinking' })
        else if (b.type === 'tool_use') blocks.push({ type: 'tool_use', id: str(b.id), name: str(b.name), input: b.input ?? null })
      }
      return { kind: 'assistant', blocks, subagent: v.parent_tool_use_id != null }
    }
    case 'user': {
      if (v.isReplay === true) return { kind: 'user_replay' }
      const content = ((v.message as J)?.content ?? []) as J[]
      const results = (Array.isArray(content) ? content : [])
        .filter((b) => b.type === 'tool_result')
        .map((b) => ({ toolUseId: str(b.tool_use_id), content: contentText(b.content), isError: b.is_error === true }))
      return results.length ? { kind: 'tool_results', results } : { kind: 'other', type }
    }
    case 'result': {
      const usage = (v.usage ?? {}) as J
      return {
        kind: 'result',
        result: {
          subtype: str(v.subtype),
          isError: v.is_error === true,
          result: typeof v.result === 'string' ? v.result : null,
          totalCostUsd: num(v.total_cost_usd),
          inputTokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens),
          outputTokens: num(usage.output_tokens),
          numTurns: num(v.num_turns),
        },
      }
    }
    case 'control_request': {
      const req = (v.request ?? {}) as J
      const requestId = str(v.request_id)
      if (req.subtype === 'can_use_tool') {
        return {
          kind: 'permission',
          request: { requestId, toolName: str(req.tool_name), input: req.input ?? null, description: typeof req.description === 'string' ? req.description : null },
        }
      }
      return { kind: 'other_control', requestId, subtype: str(req.subtype) }
    }
    case 'rate_limit_event': {
      const info = (v.rate_limit_info ?? {}) as J
      // Current CLIs list every window they know; older ones describe only the one in force.
      const raw = (info.unifiedWindows ?? { [str(info.rateLimitType) || 'limit']: info }) as Record<string, J>
      const windows: Record<string, UsageWindow> = {}
      for (const [name, w] of Object.entries(raw)) {
        // A refusal without a figure means the window is used up.
        const used = typeof w?.utilization === 'number' ? w.utilization : w?.status === 'rejected' ? 1 : null
        if (used != null) windows[name] = { used, resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null, status: str(w.status) || 'allowed' }
      }
      return { kind: 'usage', windows, rejected: info.status === 'rejected', resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : null }
    }
    default:
      return { kind: 'other', type }
  }
}

const line = (v: unknown) => JSON.stringify(v)
export const userMessage = (text: string) => line({ type: 'user', message: { role: 'user', content: text } })
export const initialize = (id: string) => line({ type: 'control_request', request_id: id, request: { subtype: 'initialize' } })
export const interrupt = (id: string) => line({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } })
export const allow = (id: string, updatedInput: unknown) =>
  line({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'allow', updatedInput } } })
export const deny = (id: string, message: string) =>
  line({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'deny', message } } })
export const controlError = (id: string, error: string) => line({ type: 'control_response', response: { subtype: 'error', request_id: id, error } })

/** AskUserQuestion input with the developer's answers merged in (question -> answer). */
export function withAnswers(input: unknown, answers: [string, string][]): unknown {
  if (!input || typeof input !== 'object') return input
  return { ...(input as J), answers: Object.fromEntries(answers) }
}

/** One-line summary of a tool call for transcripts and timeline labels. */
export function summarizeTool(name: string, input: unknown): string {
  const i = (input ?? {}) as J
  const field = (...keys: string[]) => keys.map((k) => i[k]).find((x) => typeof x === 'string') as string | undefined
  const detail =
    name === 'Bash' || name === 'PowerShell' ? field('command')
    : ['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name) ? field('file_path', 'notebook_path')
    : name === 'Grep' || name === 'Glob' ? field('pattern')
    : name === 'WebFetch' ? field('url')
    : name === 'WebSearch' ? field('query')
    : name === 'Task' || name === 'Agent' ? field('description')
    : name === 'TodoWrite' ? 'update todo list'
    : undefined
  return detail ? `${name}: ${detail.split('\n')[0]}` : name
}

export function shellCommand(name: string, input: unknown): string | null {
  if (name !== 'Bash' && name !== 'PowerShell') return null
  const c = (input as J | null)?.command
  return typeof c === 'string' ? c : null
}

// ----- command line -------------------------------------------------------------------------

export interface SpawnConfig {
  program: string
  cwd: string
  mode: { new: string } | { resume: string }
  model?: string
  permissionMode?: string
  effort?: string
  appendSystemPromptFile?: string
  settingsFile?: string
  maxBudgetUsd?: number
  env?: Record<string, string>
  /** Run the CLI and everything it starts (cargo, tests) below normal priority. */
  lowPriority: boolean
}

export function buildArgs(cfg: SpawnConfig): string[] {
  const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--permission-prompt-tool', 'stdio']
  a.push(...('new' in cfg.mode ? ['--session-id', cfg.mode.new] : ['--resume', cfg.mode.resume]))
  const opt = (flag: string, v: string | undefined) => v?.trim() && a.push(flag, v.trim())
  opt('--model', cfg.model)
  opt('--permission-mode', cfg.permissionMode)
  opt('--effort', cfg.effort)
  opt('--append-system-prompt-file', cfg.appendSystemPromptFile)
  opt('--settings', cfg.settingsFile)
  if (cfg.maxBudgetUsd && cfg.maxBudgetUsd > 0) a.push('--max-budget-usd', cfg.maxBudgetUsd.toFixed(2))
  return a
}

/** A `.js`/`.mjs` program runs with the current Node/Electron binary (used by tests). */
function resolveProgram(program: string): { cmd: string; prefix: string[]; env: Record<string, string> } {
  return /\.(c|m)?js$/i.test(program)
    ? { cmd: process.execPath, prefix: [program], env: { ELECTRON_RUN_AS_NODE: '1' } }
    : { cmd: program, prefix: [], env: {} }
}

// ----- process ------------------------------------------------------------------------------

export type ProcessEvent =
  | { kind: 'message'; msg: Incoming }
  | { kind: 'unparsed'; line: string }
  | { kind: 'stderr'; line: string }
  | { kind: 'exited'; code: number | null }

/** One Claude Code child process. Events arrive in order and always end with `exited`. */
export class ClaudeProcess {
  private child: ChildProcess
  private stdinOpen = true
  readonly pid: number | null

  constructor(cfg: SpawnConfig, onEvent: (e: ProcessEvent) => void) {
    const { cmd, prefix, env } = resolveProgram(cfg.program)
    this.child = spawn(cmd, [...prefix, ...buildArgs(cfg)], {
      cwd: cfg.cwd,
      env: { ...process.env, ...env, ...cfg.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.pid = this.child.pid ?? null
    if (this.pid && cfg.lowPriority) {
      // On Windows the priority class is inherited by everything the agent runs.
      try {
        os.setPriority(this.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // Not fatal: the agent just runs at normal priority.
      }
    }
    let exited = false
    const exit = (code: number | null) => {
      if (!exited) {
        exited = true
        onEvent({ kind: 'exited', code })
      }
    }
    this.child.on('error', (e) => {
      onEvent({ kind: 'stderr', line: e.message })
      exit(null)
    })
    this.child.stdin!.on('error', () => (this.stdinOpen = false))
    readline.createInterface({ input: this.child.stdout! }).on('line', (l) => {
      if (!l.trim()) return
      try {
        onEvent({ kind: 'message', msg: parseLine(l) })
      } catch {
        onEvent({ kind: 'unparsed', line: l })
      }
    })
    readline.createInterface({ input: this.child.stderr! }).on('line', (l) => l.trim() && onEvent({ kind: 'stderr', line: l }))
    // 'close' fires after stdout/stderr are drained, so `exited` really is last.
    this.child.on('close', (code) => exit(code))
  }

  /** True if the process failed to start (e.g. CLI not found). */
  get failedToStart() {
    return this.pid == null
  }

  send(l: string): boolean {
    if (!this.stdinOpen) return false
    this.child.stdin!.write(`${l}\n`)
    return true
  }

  get stdinIsOpen() {
    return this.stdinOpen
  }

  /** EOF: lets the CLI finish its turn and exit. */
  closeStdin() {
    if (this.stdinOpen) {
      this.stdinOpen = false
      this.child.stdin!.end()
    }
  }

  /** Kills the process and everything it started. */
  kill() {
    this.closeStdin()
    if (this.pid == null) return
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(this.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      this.child.kill('SIGKILL')
    }
  }
}

/** Who is signed in and on which plan (`claude auth status`); null when signed out or the CLI can't say. */
export function signedIn(program: string, extraEnv: Record<string, string> = {}): Promise<{ plan: string | null; email: string | null } | null> {
  const { cmd, prefix, env } = resolveProgram(program)
  return new Promise((resolve) =>
    // The exit code is 1 when signed out; the JSON on stdout says so too.
    execFile(cmd, [...prefix, 'auth', 'status'], { windowsHide: true, timeout: 20_000, env: { ...process.env, ...env, ...extraEnv } }, (_err, stdout) => {
      try {
        const v = JSON.parse(String(stdout)) as J
        resolve(v.loggedIn === true ? { plan: planLabel(str(v.subscriptionType), str(v.planTier)), email: str(v.email) || null } : null)
      } catch {
        resolve(null)
      }
    }),
  )
}

/**
 * Asks where an account stands against its limits: a one-word turn on the smallest model, kept out
 * of the session history. Rejects when Claude Code reports nothing (not signed in, bad token).
 */
export function probeUsage(program: string, cwd: string, extraEnv: Record<string, string> = {}): Promise<Usage> {
  const { cmd, prefix, env } = resolveProgram(program)
  const args = [...prefix, '-p', 'Reply with the single word ok.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--tools', '', '--no-session-persistence']
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...env, ...extraEnv } }, (err, stdout, stderr) => {
      const reports: Usage[] = []
      for (const l of String(stdout).split('\n')) {
        try {
          const m = parseLine(l)
          if (m.kind === 'usage') reports.push(m)
        } catch {
          // Not a JSON line.
        }
      }
      // The last report is the verdict; windows named only by earlier ones are kept.
      if (reports.length) resolve({ ...reports.at(-1)!, windows: Object.assign({}, ...reports.map((r) => r.windows)) })
      else reject(new Error(String(stderr).trim().split('\n').pop() || err?.message || 'Claude Code reported no usage'))
    })
    // Without this the CLI waits for input on stdin.
    child.stdin?.end()
  })
}

/** `claude --version` for the environment check. */
export function cliVersion(program: string): { ok: boolean; detail: string } {
  const { cmd, prefix, env } = resolveProgram(program)
  const r = spawnSync(cmd, [...prefix, '--version'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env }, timeout: 20_000 })
  if (r.error) return { ok: false, detail: `Claude Code CLI not found (${r.error.message}). Install it and make sure \`claude\` is on PATH.` }
  return r.status === 0 ? { ok: true, detail: r.stdout.trim() } : { ok: false, detail: (r.stderr || r.stdout).trim() }
}
