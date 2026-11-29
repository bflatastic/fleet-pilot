// Stand-in for `agy acp`, the Antigravity CLI's Agent Client Protocol server: JSON-RPC 2.0 over
// stdio, one message per line (see docs/GEMINI_INTEGRATION.md). Every line it receives is appended
// to $FAKE_AGY_LOG.
// Keywords in the user message drive behaviour: ASK asks before running its command, MERGE runs
// `gh pr merge` and COMMIT runs `git commit` (both ask, as they reach outside the sandbox),
// QUESTION asks the developer through a form and waits, ABANDON asks one and ends the turn without
// an answer, FAIL ends the turn with an error, HANG does nothing until cancelled.
// A prompt sent into a running turn is acknowledged with "Also noted"; with $FAKE_AGY_NO_STEER it
// is refused instead. With $FAKE_AGY_NO_SYSTEM_PROMPT the agent takes no system prompt.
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
/** The running turn, and what ends it early. */
let busy = null
let cancel = null
const form = {
  type: 'object',
  required: ['go'],
  properties: { go: { type: 'string', title: 'Proceed?', oneOf: [{ const: 'y', title: 'Yes', description: 'Go ahead' }, { const: 'n', title: 'No', description: 'Stop' }] } },
}

const update = (body) => send({ method: 'session/update', params: { sessionId: session, update: body } })
/** A reply, streamed in two chunks like the real one. */
function say(text) {
  const messageId = `msg-${++seq}`
  const half = Math.ceil(text.length / 2)
  for (const part of [text.slice(0, half), text.slice(half)]) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: part } })
}

async function runTurn(text) {
  if (text.includes('HANG')) return new Promise((resolve) => (cancel = () => resolve('cancelled')))
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me see' } })
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '…' } })
  say(`Working on: ${text.split('\n')[0]}`)

  const command = text.includes('MERGE') ? 'gh pr merge 7 --squash' : text.includes('COMMIT') ? `git commit -m "it's done"` : 'cargo test'
  const toolCallId = `call-${++seq}`
  // A call starts bare; what it runs arrives with the approval request or the first update.
  update({ sessionUpdate: 'tool_call', toolCallId, title: 'Run a command', kind: 'execute', status: 'pending' })
  const detail = { toolCallId, title: 'Run the tests outside the sandbox', rawInput: { command } }
  let ran = true
  if (command !== 'cargo test' || text.includes('ASK')) {
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }]
    const answer = await ask('session/request_permission', { sessionId: session, toolCall: detail, options })
    ran = answer?.outcome?.outcome === 'selected' && answer.outcome.optionId === 'yes'
  } else update({ sessionUpdate: 'tool_call_update', ...detail, status: 'in_progress' })
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: ran ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ran ? 'test result: ok' : 'Rejected' } }] })

  if (text.includes('QUESTION')) {
    const answer = await ask('elicitation/create', { sessionId: session, mode: 'form', message: 'Need a decision', requestedSchema: form })
    say(`Answer was ${answer?.action === 'accept' ? answer.content?.go : answer?.action}`)
  }
  if (text.includes('ABANDON')) request('elicitation/create', { sessionId: session, mode: 'form', message: 'Need a decision', requestedSchema: form })
  update({ sessionUpdate: 'usage_update', used: 1234, size: 100000 })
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
    const systemPrompt = process.env.FAKE_AGY_NO_SYSTEM_PROMPT ? null : { mode: { override: null } }
    return ok({ protocolVersion: 1, agentInfo: { name: 'fake-agy', version: '9.9.9' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, systemPrompt } } })
  }
  if (!ready) return id != null && fail(-32600, 'Not initialized')
  const text = String(params.prompt?.[0]?.text ?? '')
  switch (method) {
    case 'session/new':
      session = `sess_${process.pid}`
      return ok({ sessionId: session, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'fake-gemini', options: [] }] })
    case 'session/resume':
      session = params.sessionId
      return ok({})
    case 'session/prompt':
      if (params.sessionId !== session) return fail(-32002, 'session not found')
      if (busy) {
        if (process.env.FAKE_AGY_NO_STEER) return fail(-32603, 'a turn is already running')
        say(`Also noted: ${text}`)
        return busy.then((stopReason) => ok({ stopReason }), () => ok({ stopReason: 'end_turn' }))
      }
      busy = runTurn(text)
      return busy
        .then((stopReason) => ok({ stopReason }), (e) => fail(-32603, e.message))
        .finally(() => (busy = cancel = null))
    case 'session/cancel':
      return cancel?.()
    default:
      return id != null && fail(-32601, `unknown method ${method}`)
  }
})
