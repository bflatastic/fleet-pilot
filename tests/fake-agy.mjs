// Stand-in for `agy acp`, the Antigravity CLI's Agent Client Protocol server: JSON-RPC 2.0 over
// stdio, one message per line, shaped after what Antigravity CLI 1.5.20 sent on Windows (see
// docs/GEMINI_INTEGRATION.md). Every line it receives is appended to $FAKE_AGY_LOG.
// Like the real one it asks before every command, and a command the client rejects ends the turn.
// Keywords in the user message drive behaviour: ASK runs its command outside the sandbox, MERGE
// runs `gh pr merge` and COMMIT runs `git commit` (both fail inside the sandbox and are retried
// outside it), QUESTION asks the developer through a form and waits, ABANDON asks one and ends the
// turn without an answer, FAIL ends the turn with an error, HANG does nothing until cancelled.
// A prompt sent into a running turn takes that turn over: the earlier prompt is answered at once
// and the reply says "Also noted". While the turn waits for an answer the prompt is refused instead.
// With $FAKE_AGY_NO_SYSTEM_PROMPT the agent takes no system prompt.
import fs from 'node:fs'
import readline from 'node:readline'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('agy 9.9.9')
  process.exit(0)
}
if (args[0] !== 'acp') {
  console.error(`unknown command: ${args.join(' ')}`)
  process.exit(2)
}

// How it was started comes first.
if (process.env.FAKE_AGY_LOG) fs.appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify({ argv: args })}\n`)
const send = (v) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...v })}\n`)
/** Our requests to the client: id -> what to do with its answer. */
const waiting = new Map()
let seq = 100
const request = (method, params) => {
  const id = ++seq
  send({ method, id, params })
  return id
}
const ask = (method, params) => new Promise((resolve) => waiting.set(request(method, params), resolve))

let ready = false
let session = null
/** The running turn, the prompt that gets its result, and what ends it early. */
let busy = null
let turn = null
let cancel = null
const form = {
  type: 'object',
  required: ['go'],
  properties: { go: { type: 'string', title: 'Proceed?', oneOf: [{ const: 'y', title: 'Yes', description: 'Go ahead' }, { const: 'n', title: 'No', description: 'Stop' }] } },
}
/** What every prompt reports having used: 1000 tokens in (900 of them cached), 20 out. */
const usage = { inputTokens: 100, outputTokens: 20, cachedReadTokens: 900, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 1020 }
const options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]

const update = (body) => send({ method: 'session/update', params: { sessionId: session, update: body } })
/** A reply, streamed in two chunks like the real one. */
function say(text) {
  const messageId = `msg-${++seq}`
  const half = Math.ceil(text.length / 2)
  for (const part of [text.slice(0, half), text.slice(half)]) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: part } })
}

/** One command: announced, asked about, then run. False when the client said no. */
async function run(command, outside) {
  const rawInput = { ...(outside && { BypassSandbox: true }), CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'Check the work' }
  const call = { toolCallId: `call_${++seq}`, name: 'run_command', args: rawInput, kind: 'execute', title: command, rawInput }
  const done = (status, output, exit_code) => update({ sessionUpdate: 'tool_call_update', ...call, status, rawOutput: { output, exit_code }, content: [{ type: 'content', content: { type: 'text', text: output } }] })
  update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
  update({ sessionUpdate: 'tool_call_update', ...call, status: 'pending' })
  const answer = await ask('session/request_permission', { sessionId: session, toolCall: { sessionUpdate: 'tool_call', ...call, status: 'pending' }, options })
  if (answer?.outcome?.optionId !== 'allow') {
    done('failed', `permission check failed for unsandboxed "${command}": user denied permission to run command`)
    // The real one takes a moment to wind the turn down.
    await new Promise((resolve) => setTimeout(resolve, 100))
    return false
  }
  update({ sessionUpdate: 'tool_call_update', ...call, status: 'in_progress' })
  // The sandbox is read-only and offline: git's own folder and GitHub are out of reach.
  const ok = outside || command === 'cargo test'
  done('completed', `Created At: 2026-01-01T00:00:00+00:00\nCompleted At: 2026-01-01T00:00:01+00:00\nCommand exited with code ${ok ? 0 : 1}.\n\nCommand output:\n${ok ? 'test result: ok' : 'Permission denied'}\n`, ok ? 0 : 1)
  return true
}

async function runTurn(text) {
  if (text.includes('HANG')) return new Promise((resolve) => (cancel = () => resolve('cancelled')))
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me see' } })
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '…' } })
  say(`Working on: ${text.split('\n')[0]}`)

  const command = text.includes('MERGE') ? 'gh pr merge 7 --squash' : text.includes('COMMIT') ? `git commit -m "it's done"` : 'cargo test'
  const sandboxed = command === 'cargo test' && !text.includes('ASK')
  // What the sandbox stops is tried inside it first.
  if (command !== 'cargo test' && !(await run(command, false))) return 'end_turn'
  if (!(await run(command, !sandboxed))) return 'end_turn'

  if (text.includes('QUESTION')) {
    const answer = await ask('elicitation/create', { sessionId: session, mode: 'form', message: 'Need a decision', requestedSchema: form })
    say(`Answer was ${answer?.action === 'accept' ? answer.content?.go : answer?.action}`)
  }
  if (text.includes('ABANDON')) request('elicitation/create', { sessionId: session, mode: 'form', message: 'Need a decision', requestedSchema: form })
  update({ sessionUpdate: 'usage_update', used: 1234, size: 1048576 })
  if (text.includes('FAIL')) throw new Error('it broke')
  return 'end_turn'
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (process.env.FAKE_AGY_LOG) fs.appendFileSync(process.env.FAKE_AGY_LOG, `${line}\n`)
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params = {} } = msg
  if (!method) {
    // The client's answer to one of our requests.
    waiting.get(id)?.(msg.result)
    waiting.delete(id)
    return
  }
  const ok = (result) => send({ id, result })
  const fail = (code, message) => send({ id, error: { code, message } })
  if (msg.jsonrpc !== '2.0') return id != null && fail(-32600, 'Not JSON-RPC 2.0')
  if (method === 'initialize') {
    ready = true
    // The system prompt is Antigravity's own extension, announced under _meta.
    const _meta = { antigravity: { tier: true, ...(!process.env.FAKE_AGY_NO_SYSTEM_PROMPT && { systemPrompt: { append: true } }) } }
    return ok({ protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '9.9.9' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} }, _meta } })
  }
  if (!ready) return id != null && fail(-32600, 'Not initialized')
  // Images come before the words.
  const text = String(params.prompt?.find?.((b) => b.type === 'text')?.text ?? '')
  switch (method) {
    case 'session/new':
      session = `sess_${process.pid}`
      return ok({ sessionId: session, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'fake-gemini', options: [] }] })
    case 'session/resume':
      session = params.sessionId
      return ok({ sessionId: session })
    case 'session/prompt':
      if (params.sessionId !== session) return fail(-32002, 'session not found')
      if (busy) {
        if (waiting.size) return fail(-32603, `Can't add this prompt to session ${session}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`)
        send({ id: turn, result: { stopReason: 'end_turn', usage } })
        turn = id
        return say(`Also noted: ${text}`)
      }
      turn = id
      busy = runTurn(text)
      return busy
        .then((stopReason) => send({ id: turn, result: { stopReason, usage } }), (e) => send({ id: turn, error: { code: -32603, message: e.message } }))
        .finally(() => (busy = cancel = null))
    case 'session/cancel':
      return cancel?.()
    default:
      return id != null && fail(-32601, `unknown method ${method}`)
  }
})
