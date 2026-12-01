// Codex CLI integration: `codex app-server` (JSON-RPC over stdio), translated into the events the
// engine already handles for Claude Code (see claude.ts). See docs/CODEX_INTEGRATION.md.

import { num, str, type Agent, type Block, type ChildOptions, type ImageFile, type J, type ProcessEvent, type ToolResult } from './claude'
import { RpcChild } from './rpc'

export interface CodexConfig extends ChildOptions {
  program: string
  /** The thread to continue; null starts a new one. */
  thread: string | null
  /** Fleet Pilot's rules for a new thread. A resumed thread keeps the ones it started with. */
  instructions: string
  /** Empty: Codex's own default. */
  model?: string
  effort?: string
  /** A reviewer: it reads the folder but writes nothing. */
  readOnly?: boolean
}

const USER_INPUT = 'item/tool/requestUserInput'
/** Streamed text nobody reads here; each finished item arrives whole. Command output stays on as a sign of life. */
const NOT_NEEDED = ['item/agentMessage/delta', 'item/plan/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta']

const textInput = (text: string, images: ImageFile[] = []) => [{ type: 'text', text, text_elements: [] }, ...images.map((i) => ({ type: 'localImage', path: i.path }))]
/** Told to a new thread, so Codex doesn't try each such command sandboxed first and fail. */
const SANDBOX_NOTE =
  "Your sandbox cannot write to git's own folder (the index and commits live there) or reach the network. For git commands that change the repository (add, commit, push) and for gh commands, request approval straight away instead of trying them sandboxed first: Fleet Pilot approves the routine ones by itself."

/** One program-and-arguments line as Codex prints it (POSIX quoting), split back up; null if it isn't well formed. */
function argv(line: string): string[] | null {
  const token = /\s*(?:'([^']*)'|"((?:[^"\\]|\\.)*)"|([^\s'"]+))(?=\s|$)/y
  const out: string[] = []
  while (token.lastIndex < line.length) {
    const m = token.exec(line)
    if (!m) return null
    out.push(m[1] ?? m[2]?.replace(/\\(.)/g, '$1') ?? m[3]!)
  }
  return out
}

/**
 * Codex on Windows runs everything through a PowerShell call. The command inside it is what the
 * developer and the command rules should see; any other shape is shown as it came.
 */
export function shell(command: string): { name: 'Bash' | 'PowerShell'; command: string } {
  const a = argv(command.trim())
  return a?.length === 3 && /powershell(\.exe)?$/i.test(a[0]!) && a[1] === '-Command' ? { name: 'PowerShell', command: a[2]! } : { name: 'Bash', command }
}

const changes = (item: J) => (Array.isArray(item.changes) ? (item.changes as J[]) : [])

/** A Codex item that is a tool call, as the engine's block; null for the rest (messages, plans…). */
export function toolUse(item: J): Block | null {
  const id = str(item.id)
  switch (item.type) {
    case 'commandExecution': {
      const { name, command } = shell(str(item.command))
      return { type: 'tool_use', id, name, input: { command } }
    }
    case 'fileChange':
      return { type: 'tool_use', id, name: 'Edit', input: { file_path: changes(item).map((c) => str(c.path)).join(', ') } }
    case 'mcpToolCall':
      return { type: 'tool_use', id, name: `mcp__${str(item.server)}__${str(item.tool)}`, input: item.arguments ?? null }
    case 'webSearch':
      return { type: 'tool_use', id, name: 'WebSearch', input: { query: str(item.query) } }
    case 'reasoning':
      return { type: 'thinking' }
    default:
      return null
  }
}

/** How a tool call ended; null for items `toolUse` doesn't report. */
export function toolResult(item: J): ToolResult | null {
  const toolUseId = str(item.id)
  const failed = item.status === 'failed' || item.status === 'declined'
  switch (item.type) {
    case 'commandExecution':
      return { toolUseId, content: str(item.aggregatedOutput) || (item.status === 'declined' ? 'Declined' : ''), isError: failed || (typeof item.exitCode === 'number' && item.exitCode !== 0) }
    case 'fileChange':
      return { toolUseId, content: changes(item).map((c) => `${str((c.kind as J)?.type) || str(c.kind)} ${str(c.path)}`.trim()).join('\n'), isError: failed }
    case 'mcpToolCall':
      return { toolUseId, content: str((item.error as J)?.message), isError: failed || item.error != null }
    case 'webSearch':
      return { toolUseId, content: '', isError: false }
    default:
      return null
  }
}

/** A request of Codex's that waits for the developer; a question's ids by its text. */
interface Ask {
  id: unknown
  method: string
  questions?: Map<string, string>
}

/** One `codex app-server` child process, holding one thread. */
export class CodexProcess extends RpcChild<Ask> implements Agent {
  private thread: string | null = null
  /** The running turn. */
  private turn: string | null = null
  /** A turn/start or turn/steer is on its way; later messages wait so they stay in order. */
  private sending = false
  private outbox: { text: string; images?: ImageFile[] }[] = []
  /** Running tool calls: an approval request names the item it is about. */
  private started = new Map<string, Extract<Block, { type: 'tool_use' }>>()
  private lastText: string | null = null
  private lastError = ''
  /** The thread's token total before this process started. */
  private before: { input: number; output: number } | null = null

  constructor(private cfg: CodexConfig, onEvent: (e: ProcessEvent) => void) {
    super(cfg.program, ['app-server'], cfg, onEvent)
    const init = { clientInfo: { name: 'fleet_pilot', title: 'Fleet Pilot', version: '1' }, capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: NOT_NEEDED } }
    this.call('initialize', init, (_r, error) => {
      if (error) return this.fail(error)
      this.write({ method: 'initialized', params: {} })
      this.openThread()
    })
  }

  private openThread() {
    const { cwd, thread, instructions, model, readOnly } = this.cfg
    // Codex works freely inside the worktree and asks before reaching outside it (the network included).
    const policy = { cwd, approvalPolicy: 'on-request', sandbox: readOnly ? 'read-only' : 'workspace-write', ...(model ? { model } : {}) }
    const params = thread ? { threadId: thread, excludeTurns: true, ...policy } : { ...policy, developerInstructions: [instructions.trim(), SANDBOX_NOTE].filter(Boolean).join('\n\n') }
    this.call(thread ? 'thread/resume' : 'thread/start', params, (r, error) => {
      const id = str((r.thread as J)?.id)
      if (error || !id) return this.fail(error ?? 'Codex did not open a conversation')
      this.thread = id
      this.msg({ kind: 'init', sessionId: id, model: str(r.model) || str((r.thread as J).model) })
      this.flush()
    })
  }

  protected onNotification(method: string, p: J) {
    const item = (p.item ?? {}) as J
    switch (method) {
      case 'turn/started':
        this.turn = str((p.turn as J)?.id) || this.turn
        break
      case 'item/started': {
        const block = toolUse(item)
        if (!block) break
        if (block.type === 'tool_use') this.started.set(block.id, block)
        return this.msg({ kind: 'assistant', blocks: [block], subagent: false })
      }
      case 'item/completed': {
        if (item.type === 'agentMessage' && str(item.text).trim()) {
          this.lastText = str(item.text)
          return this.msg({ kind: 'assistant', blocks: [{ type: 'text', text: this.lastText }], subagent: false })
        }
        const result = toolResult(item)
        if (!result) break
        this.started.delete(result.toolUseId)
        return this.msg({ kind: 'tool_results', results: [result] })
      }
      case 'thread/tokenUsage/updated': {
        const usage = (p.tokenUsage ?? {}) as J
        const [total, last] = [(usage.total ?? {}) as J, (usage.last ?? {}) as J]
        // A resumed thread's total includes its earlier runs; the engine adds those itself.
        this.before ??= { input: num(total.inputTokens) - num(last.inputTokens), output: num(total.outputTokens) - num(last.outputTokens) }
        this.tokens = { input: num(total.inputTokens) - this.before.input, output: num(total.outputTokens) - this.before.output }
        break
      }
      case 'error':
        if (p.willRetry !== true) this.lastError = str((p.error as J)?.message)
        break
      case 'serverRequest/resolved': {
        // Codex dropped a request nobody answered (its turn ended, or it timed out).
        const requestId = String(p.requestId)
        if (this.asks.delete(requestId)) return this.msg({ kind: 'permission_cleared', requestId })
        break
      }
      case 'turn/completed': {
        const turn = (p.turn ?? {}) as J
        const failed = turn.status === 'failed'
        const result = failed ? str((turn.error as J)?.message) || this.lastError || 'The turn failed' : this.lastText
        this.turn = null
        this.turns++
        this.lastText = null
        this.lastError = ''
        return this.msg({ kind: 'result', result: { subtype: str(turn.status), isError: failed, result, totalCostUsd: 0, inputTokens: this.tokens.input, outputTokens: this.tokens.output, numTurns: this.turns } })
      }
    }
    // Anything else still shows the agent is alive.
    this.msg({ kind: 'other', type: method })
  }

  protected onRequest(id: unknown, method: string, p: J) {
    const requestId = String(id)
    const ask = (toolName: string, input: unknown, questions?: Map<string, string>) => {
      this.asks.set(requestId, { id, method, questions })
      const host = str((p.networkApprovalContext as J)?.host)
      this.msg({ kind: 'permission', request: { requestId, toolName, input, description: str(p.reason) || (host ? `Network access to ${host}` : null) } })
    }
    const item = this.started.get(str(p.itemId))
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const sh = shell(str(p.command))
        return ask(item?.name ?? sh.name, item?.input ?? { command: sh.command })
      }
      case 'item/fileChange/requestApproval':
        return ask('Edit', item?.input ?? {})
      case USER_INPUT: {
        const list = (Array.isArray(p.questions) ? p.questions : []) as J[]
        const questions = list.map((q) => ({ question: str(q.question), header: str(q.header), multiSelect: false, options: Array.isArray(q.options) ? q.options : [] }))
        return ask('AskUserQuestion', { questions }, new Map(list.map((q) => [str(q.question), str(q.id)])))
      }
      // Grants nothing: wider permissions for a whole turn are not something the Inbox can show yet.
      case 'item/permissions/requestApproval':
        this.write({ id, result: { permissions: {}, scope: 'turn' } })
        return this.msg({ kind: 'status', subtype: 'permission_denied', detail: `Codex asked for wider permissions${str(p.reason) ? ` (${str(p.reason)})` : ''}; Fleet Pilot does not grant those` })
      case 'mcpServer/elicitation/request':
        return this.write({ id, result: { action: 'decline', content: null, _meta: null } })
      default:
        this.asks.set(requestId, { id, method })
        return this.msg({ kind: 'other_control', requestId, subtype: method })
    }
  }

  private decide(requestId: string, decision: 'accept' | 'decline') {
    this.reply(requestId, (ask) => ({ result: ask.method === USER_INPUT ? { answers: {} } : { decision } }))
  }

  private flush() {
    const threadId = this.thread
    if (this.sending || !threadId || !this.outbox.length) return
    const message = this.outbox.shift()!
    const input = textInput(message.text, message.images)
    this.sending = true
    if (this.turn) {
      this.call('turn/steer', { threadId, input, expectedTurnId: this.turn }, (_r, error) => {
        this.sending = false
        if (error) {
          // The turn ended in the meantime: the message starts the next one.
          this.turn = null
          this.outbox.unshift(message)
        } else this.msg({ kind: 'user_replay' })
        this.flush()
      })
    } else {
      this.call('turn/start', { threadId, input, ...(this.cfg.effort ? { effort: this.cfg.effort } : {}) }, (r, error) => {
        this.sending = false
        if (error) return this.fail(error)
        this.turn = str((r.turn as J)?.id) || this.turn
        this.msg({ kind: 'user_replay' })
        this.flush()
      })
    }
  }

  user(text: string, images?: ImageFile[]) {
    this.outbox.push({ text, images })
    this.flush()
  }

  interrupt() {
    if (this.thread && this.turn) this.call('turn/interrupt', { threadId: this.thread, turnId: this.turn }, () => {})
  }

  allow(requestId: string) {
    this.decide(requestId, 'accept')
  }

  answer(requestId: string, _input: unknown, answers: [string, string][]) {
    this.reply(requestId, (ask) => ({ result: { answers: Object.fromEntries(answers.map(([question, a]) => [ask.questions?.get(question) ?? question, { answers: [a] }])) } }))
  }

  deny(requestId: string, message: string) {
    this.decide(requestId, 'decline')
    // A decline carries no reason, so the developer's words follow as a message in the same turn.
    if (this.thread && this.turn) this.call('turn/steer', { threadId: this.thread, input: textInput(message), expectedTurnId: this.turn }, () => {})
  }
}
