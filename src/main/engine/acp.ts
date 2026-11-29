// Gemini through the Antigravity CLI: `agy acp`, an Agent Client Protocol server (JSON-RPC over
// stdio), translated into the events the engine already handles for Claude Code (see claude.ts).
// See docs/GEMINI_INTEGRATION.md.

import { base64, num, str, type Agent, type Block, type ChildOptions, type ImageFile, type J, type ProcessEvent, type ToolResult } from './claude'
import { RpcChild } from './rpc'

export interface AcpConfig extends ChildOptions {
  program: string
  /** The conversation to continue; null starts a new one. */
  thread: string | null
  /** Craft Pilot's rules for a new conversation. A resumed one keeps the ones it started with. */
  instructions: string
}

type ToolUse = Extract<Block, { type: 'tool_use' }>
/** A request of the agent's that waits for the developer: a permission's options, or a form's fields by question. */
interface Ask {
  id: unknown
  options?: J[]
  fields?: Map<string, { key: string; value: (answer: string) => unknown }>
}

const list = (v: unknown) => (Array.isArray(v) ? (v as J[]) : [])
const textBlocks = (text: string) => [{ type: 'text', text }]
const CANCELLED = { outcome: { outcome: 'cancelled' } }
/** agy runs commands in PowerShell on Windows. */
const SHELL = process.platform === 'win32' ? 'PowerShell' : 'Bash'
/** agy writes a finished call's Windows paths as /C:/…. */
const local = (path: unknown) => str(path).replace(/^\/(?=[A-Za-z]:\/)/, '')

/** An ACP tool call (the first notice merged with its updates) as the engine's block. */
export function toolUse(call: J): ToolUse {
  const block = (name: string, input: unknown): ToolUse => ({ type: 'tool_use', id: str(call.toolCallId), name, input })
  const title = str(call.title)
  const raw = (call.rawInput ?? {}) as J
  const paths = [...list(call.locations), ...list(call.content).filter((c) => c.type === 'diff')].map((x) => local(x.path)).filter(Boolean)
  const file = { file_path: [...new Set(paths)].join(', ') || title }
  switch (call.kind) {
    case 'execute':
      return block(SHELL, { command: str(raw.CommandLine) || title })
    case 'edit':
    case 'delete':
    case 'move':
      return block('Edit', file)
    case 'read':
      return block('Read', file)
    case 'search':
      return block('Grep', { pattern: title })
    case 'fetch':
      return block('WebFetch', { url: str(raw.url) || title })
    default:
      return block(str(call.name) || title || 'Tool', call.rawInput ?? null)
  }
}

/** How a finished tool call ended. A command that exits with an error is still `completed` for agy. */
export function toolResult(call: J): ToolResult {
  // A command's output starts with when it ran.
  const shown = list(call.content).map((c) => (c.type === 'diff' ? `update ${local(c.path)}` : str((c.content as J)?.text).replace(/^Created At: .*\nCompleted At: .*\n/, '')))
  const exit = num(((call.rawOutput ?? {}) as J).exit_code)
  return { toolUseId: str(call.toolCallId), content: shown.filter(Boolean).join('\n') || str(call.rawOutput), isError: call.status === 'failed' || exit !== 0 }
}

/** A form field's choices as [label, value, description]; none means free text. */
function choices(field: J): [string, unknown, string][] {
  if (field.type === 'boolean') return [['Yes', true, ''], ['No', false, '']]
  const of = field.type === 'array' ? ((field.items ?? {}) as J) : field
  const titled = list(of.oneOf ?? of.anyOf).map((o): [string, unknown, string] => [str(o.title) || str(o.const), o.const, str(o.description)])
  return titled.length ? titled : (Array.isArray(of.enum) ? of.enum : []).map((v): [string, unknown, string] => [String(v), v, ''])
}

/** One `agy acp` child process, holding one conversation. */
export class AcpProcess extends RpcChild<Ask> implements Agent {
  private session: string | null = null
  /** Messages sent before the conversation was open. */
  private outbox: { text: string; images?: ImageFile[] }[] = []
  /** Prompts without a response yet: the turn runs until the last one has it. */
  private open = 0
  /** Prompts the agent refused while a turn ran; they go once it ends. */
  private late: J[][] = []
  /** Tool calls in progress, as known so far (a call may start bare and be filled in by updates), and whether the engine has been told. */
  private tools = new Map<string, { call: J; told: boolean }>()
  /** The reply being streamed, and which message it belongs to. */
  private text = ''
  private from = ''
  private thinking = false
  private lastText: string | null = null
  /** Rules to hand over with the first message, for an agent that takes no system prompt. */
  private preface = ''

  constructor(private cfg: AcpConfig, onEvent: (e: ProcessEvent) => void) {
    // --sandbox: a command can only read, and has no network, unless it asks to run outside the sandbox.
    super(cfg.program, ['acp', '--sandbox'], cfg, onEvent, { jsonrpc: '2.0' })
    const init = { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } }, clientInfo: { name: 'craft_pilot', title: 'Craft Pilot', version: '1' } }
    this.call('initialize', init, (r, error) => (error ? this.fail(error) : this.openSession(r)))
  }

  private openSession(init: J) {
    const { cwd, thread, instructions } = this.cfg
    const rules = instructions.trim()
    // The system prompt is Antigravity's own extension of the protocol.
    const can = ((((init.agentCapabilities ?? {}) as J)._meta ?? {}) as J).antigravity as { systemPrompt?: { append?: boolean } } | undefined
    let params: J = { cwd, mcpServers: [] }
    if (thread) params = { ...params, sessionId: thread }
    else if (rules && can?.systemPrompt?.append) params = { ...params, _meta: { antigravity: { systemPrompt: { append: rules } } } }
    else this.preface = rules
    this.call(thread ? 'session/resume' : 'session/new', params, (r, error) => {
      const id = thread ?? str(r.sessionId)
      if (error) return this.fail(/authenticat/i.test(error) ? `${error}. Run \`agy\` once in a terminal to sign in.` : error)
      if (!id) return this.fail('The agent did not open a conversation')
      this.session = id
      this.msg({ kind: 'init', sessionId: id, model: str(list(r.configOptions).find((o) => o.category === 'model' || o.id === 'model')?.currentValue) })
      for (const m of this.outbox.splice(0)) this.prompt(m.text, true, m.images)
    })
  }

  /** `ours`: a message the engine sent and counts; false for one this driver adds to a running turn. */
  private prompt(text: string, ours = true, images: ImageFile[] = []) {
    const body = [this.preface, text].filter(Boolean).join('\n\n')
    this.preface = ''
    this.sendPrompt([...images.map((i) => ({ type: 'image', mimeType: i.mime, data: base64(i.path) })), ...textBlocks(body)], ours)
  }

  private sendPrompt(prompt: J[], ours: boolean) {
    this.open++
    if (ours) this.msg({ kind: 'user_replay' })
    this.call('session/prompt', { sessionId: this.session, prompt }, (r, error) => {
      this.open--
      // Each prompt reports what it used; cached input counts as input, as it does for Claude.
      const usage = (r.usage ?? {}) as J
      this.tokens.input += num(usage.totalTokens) - num(usage.outputTokens)
      this.tokens.output += num(usage.outputTokens)
      // Refused because a turn is running: it becomes the next turn.
      if (error && this.open > 0) return void this.late.push(prompt)
      if (this.open > 0) return
      const next = error ? undefined : this.late.shift()
      if (next) return this.sendPrompt(next, false)
      this.endTurn(str(r.stopReason), error)
    })
  }

  private endTurn(stop: string, error: string | null) {
    this.flush()
    this.abandon()
    this.tools.clear()
    this.turns++
    const said = this.lastText
    this.lastText = null
    if (error) return this.fail(error)
    const failed = stop !== 'end_turn' && stop !== 'cancelled'
    this.msg({ kind: 'result', result: { subtype: stop, isError: failed, result: failed ? `The turn stopped early: ${stop.replaceAll('_', ' ')}` : said, totalCostUsd: 0, inputTokens: this.tokens.input, outputTokens: this.tokens.output, numTurns: this.turns } })
  }

  /** Requests nobody answered before their turn ended: the protocol wants each closed as cancelled. */
  private abandon() {
    for (const requestId of [...this.asks.keys()]) this.drop(requestId)
  }

  private drop(requestId: string) {
    if (!this.asks.has(requestId)) return
    this.reply(requestId, (ask) => (ask.fields ? { result: { action: 'cancel' } } : ask.options ? { result: CANCELLED } : { error: { code: -32800, message: 'Request cancelled' } }))
    this.msg({ kind: 'permission_cleared', requestId })
  }

  /** The streamed reply so far becomes one message. */
  private flush() {
    this.thinking = false
    const text = this.text
    this.text = ''
    if (!text.trim()) return
    this.lastText = text
    this.msg({ kind: 'assistant', blocks: [{ type: 'text', text }], subagent: false })
  }

  /** Merges a tool call notice into what is known of the call and tells the engine what is new. */
  private onTool(update: J, asked = false): J {
    this.flush()
    const id = str(update.toolCallId)
    const seen = this.tools.get(id)
    // An update carries only what changed.
    const call: J = { ...seen?.call, ...Object.fromEntries(Object.entries(update).filter(([, v]) => v != null)) }
    const status = str(call.status) || 'pending'
    const told = seen?.told || asked || status !== 'pending'
    if (told && !seen?.told) this.msg({ kind: 'assistant', blocks: [toolUse(call)], subagent: false })
    if (status === 'completed' || status === 'failed') {
      this.tools.delete(id)
      this.msg({ kind: 'tool_results', results: [toolResult(call)] })
    } else this.tools.set(id, { call, told })
    return call
  }

  protected onNotification(method: string, p: J) {
    if (method === '$/cancel_request') return this.drop(String(p.requestId))
    const update = (p.update ?? {}) as J
    const kind = method === 'session/update' ? str(update.sessionUpdate) : method
    switch (kind) {
      case 'agent_message_chunk': {
        const from = str(update.messageId)
        if (from !== this.from) this.flush()
        this.from = from
        this.thinking = false
        this.text += str((update.content as J)?.text)
        break
      }
      case 'agent_thought_chunk':
        if (this.thinking) break
        this.flush()
        this.thinking = true
        return this.msg({ kind: 'assistant', blocks: [{ type: 'thinking' }], subagent: false })
      case 'tool_call':
      case 'tool_call_update':
        return void this.onTool(update)
    }
    // Anything else still shows the agent is alive.
    this.msg({ kind: 'other', type: kind })
  }

  protected onRequest(id: unknown, method: string, p: J) {
    const requestId = String(id)
    switch (method) {
      case 'session/request_permission': {
        const call = this.onTool((p.toolCall ?? {}) as J, true)
        const { name, input } = toolUse(call)
        const raw = (call.rawInput ?? {}) as J
        this.asks.set(requestId, { id, options: list(p.options) })
        // agy asks before every command, also one that stays in its sandbox.
        return this.msg({ kind: 'permission', request: { requestId, toolName: name, input, description: str(raw.toolSummary) || null, sandboxed: call.kind === 'execute' && raw.BypassSandbox !== true } })
      }
      case 'elicitation/create': {
        const form = Object.entries((((p.requestedSchema ?? {}) as J).properties ?? {}) as Record<string, J>)
        // Only forms can be shown; a link to open is not something the Inbox offers.
        if (p.mode !== 'form' || !form.length) return this.write({ id, result: { action: 'decline' } })
        this.flush()
        const fields: NonNullable<Ask['fields']> = new Map()
        const questions = form.map(([key, field], i) => {
          const options = choices(field)
          const values = new Map(options.map(([label, value]) => [label, value]))
          const pick = (a: string) => (values.has(a) ? values.get(a) : a)
          const question = [...new Set([i ? '' : str(p.message), str(field.title) || str(field.description) || key])].filter(Boolean).join('\n\n')
          // The Inbox joins several picks with ", ".
          fields.set(question, { key, value: field.type === 'array' ? (a) => a.split(', ').map(pick) : field.type === 'number' || field.type === 'integer' ? Number : pick })
          return { question, header: str(field.title) || key, multiSelect: field.type === 'array', options: options.map(([label, , description]) => ({ label, description })) }
        })
        this.asks.set(requestId, { id, fields })
        return this.msg({ kind: 'permission', request: { requestId, toolName: 'AskUserQuestion', input: { questions }, description: null } })
      }
      default:
        this.asks.set(requestId, { id })
        return this.msg({ kind: 'other_control', requestId, subtype: method })
    }
  }

  private decide(requestId: string, want: 'allow' | 'reject') {
    this.reply(requestId, (ask) => {
      if (!ask.options) return { result: { action: 'decline' } }
      const option = ask.options.find((o) => o.kind === `${want}_once`) ?? ask.options.find((o) => str(o.kind).startsWith(want))
      return { result: option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : CANCELLED }
    })
  }

  user(text: string, images?: ImageFile[]) {
    if (this.session) this.prompt(text, true, images)
    else this.outbox.push({ text, images })
  }

  interrupt() {
    if (!this.session || !this.open) return
    this.write({ method: 'session/cancel', params: { sessionId: this.session } })
    this.abandon()
  }

  allow(requestId: string) {
    this.decide(requestId, 'allow')
  }

  answer(requestId: string, _input: unknown, answers: [string, string][]) {
    this.reply(requestId, (ask) => ({ result: { action: 'accept', content: Object.fromEntries(answers.flatMap(([question, a]) => (ask.fields?.has(question) ? [[ask.fields.get(question)!.key, ask.fields.get(question)!.value(a)]] : []))) } }))
  }

  deny(requestId: string, message: string) {
    this.decide(requestId, 'reject')
    // A rejection carries no reason, so the developer's words follow as a message in the same turn.
    if (this.open && message) this.prompt(message, false)
  }
}
