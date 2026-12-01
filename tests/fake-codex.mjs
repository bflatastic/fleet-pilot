// Stand-in for `codex app-server`: JSON-RPC over stdio, one message per line (see
// docs/CODEX_INTEGRATION.md). Every line it receives is appended to $FAKE_CODEX_LOG.
// Shaped after Codex CLI 0.172 on Windows: commands arrive inside a PowerShell call.
// Keywords in the user message drive behaviour: ASK asks before running its command, MERGE runs
// `gh pr merge` and COMMIT runs `git commit` (both ask, as they reach outside the sandbox),
// QUESTION asks the developer a question and waits, TIMEOUT asks one that
// Codex withdraws by itself after the turn, FAIL ends the turn with an error, HANG does nothing
// until interrupted. A message steered into a running turn is acknowledged with "Also noted".
// Asked to review (Fleet Pilot's review message), it asks for changes in round 1 and approves
// after that, or in every round with $FAKE_CODEX_PICKY set.
// A resumed thread reports token totals that include its earlier runs, like the real one.
import fs from 'node:fs'
import readline from 'node:readline'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('codex-cli 9.9.9')
  process.exit(0)
}
if (args[0] !== 'app-server') {
  console.error(`unknown command: ${args.join(' ')}`)
  process.exit(2)
}

const send = (v) => process.stdout.write(`${JSON.stringify(v)}\n`)
const notify = (method, params) => send({ method, params })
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
let thread = null
let turn = null
let turns = 0
const total = { inputTokens: 0, outputTokens: 0 }
const question = { id: 'q1', header: 'Go', question: 'Proceed?', isOther: false, isSecret: false, options: [{ label: 'Yes', description: 'Go ahead' }, { label: 'No', description: 'Stop' }] }

function say(turnId, text) {
  const item = { type: 'agentMessage', id: `msg-${++seq}`, text, phase: null }
  notify('item/started', { item: { ...item, text: '' }, threadId: thread, turnId })
  notify('item/completed', { item, threadId: thread, turnId })
}

function finish(turnId, status, error = null) {
  turn = null
  turns++
  notify('turn/completed', { threadId: thread, turn: { id: turnId, status, items: [], error } })
}

async function runTurn(turnId, text) {
  const scope = { threadId: thread, turnId }
  notify('turn/started', { threadId: thread, turn: { id: turnId, status: 'inProgress', items: [], error: null } })
  // A review message is no test script: its words (CHANGES) would read as keywords.
  const review = !text.startsWith('Review the commits') ? null : text.includes('(round 1 of') ? 'first' : 'again'
  if (review) text = ''
  if (text.includes('HANG')) return
  const thinking = { type: 'reasoning', id: `${turnId}-think`, summary: [], content: [] }
  notify('item/started', { item: thinking, ...scope })
  notify('item/completed', { item: thinking, ...scope })
  say(turnId, `Working on: ${text.split('\n')[0]}`)

  const script = text.includes('MERGE') ? 'gh pr merge 7 --squash' : text.includes('COMMIT') ? `git commit -m "it's done"` : 'cargo test'
  // Printed with POSIX quoting: single quotes, or double quotes with backslash escapes when the command has a single quote.
  const quoted = script.includes("'") ? `"${script.replace(/["\\$`]/g, '\\$&')}"` : `'${script}'`
  const wrapped = `"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command ${quoted}`
  const command = { type: 'commandExecution', id: `${turnId}-cmd`, command: wrapped, cwd: process.cwd(), status: 'inProgress', commandActions: [{ type: 'unknown', command: script }], aggregatedOutput: null, exitCode: null }
  notify('item/started', { item: command, ...scope })
  let ran = true
  if (script !== 'cargo test' || text.includes('ASK')) {
    const id = request('item/commandExecution/requestApproval', { ...scope, itemId: command.id, reason: 'needs network access', command: wrapped, availableDecisions: ['accept', 'cancel'] })
    const answer = await new Promise((resolve) => waiting.set(id, resolve))
    notify('serverRequest/resolved', { threadId: thread, requestId: id })
    ran = answer?.decision === 'accept'
  }
  notify('item/completed', { item: { ...command, status: ran ? 'completed' : 'declined', aggregatedOutput: ran ? 'test result: ok' : null, exitCode: ran ? 0 : null }, ...scope })

  if (text.includes('QUESTION')) {
    const answer = await ask('item/tool/requestUserInput', { ...scope, itemId: `${turnId}-q`, isBlocking: true, autoResolutionMs: null, questions: [question] })
    say(turnId, `Answer was ${answer?.answers?.q1?.answers?.[0] ?? 'none'}`)
  }
  const optional = text.includes('TIMEOUT') ? request('item/tool/requestUserInput', { ...scope, itemId: `${turnId}-q`, isBlocking: false, autoResolutionMs: 100, questions: [question] }) : null

  total.inputTokens += 10
  total.outputTokens += 20
  notify('thread/tokenUsage/updated', { ...scope, tokenUsage: { total: { ...total }, last: { inputTokens: 10, outputTokens: 20 }, modelContextWindow: null } })
  if (review) {
    const pick = review === 'first' || process.env.FAKE_CODEX_PICKY ? 'src/a.ts:3 drops the error.\n\nCHANGES REQUESTED' : 'Nothing left to change.\n\nAPPROVED'
    say(turnId, pick)
  }
  if (text.includes('FAIL')) finish(turnId, 'failed', { message: 'it broke', codexErrorInfo: null, additionalDetails: null })
  else finish(turnId, 'completed')
  if (optional != null) setTimeout(() => notify('serverRequest/resolved', { threadId: thread, requestId: optional }), 100)
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${line}\n`)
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
  const fail = (message) => send({ id, error: { code: -32600, message } })
  if (method === 'initialize') {
    ready = true
    return ok({ userAgent: 'fake-codex', platformFamily: 'windows', platformOs: 'windows' })
  }
  if (!ready) return id != null && fail('Not initialized')
  switch (method) {
    case 'initialized':
      return
    case 'thread/start':
      thread = `thr_${process.pid}`
      ok({ thread: { id: thread, sessionId: thread }, model: 'fake-codex' })
      return notify('thread/started', { thread: { id: thread } })
    case 'thread/resume':
      thread = params.threadId
      Object.assign(total, { inputTokens: 1000, outputTokens: 500 })
      return ok({ thread: { id: thread, sessionId: thread }, model: 'fake-codex' })
    case 'turn/start': {
      if (!thread || params.threadId !== thread) return fail('thread not found')
      turn = `turn_${turns + 1}`
      ok({ turn: { id: turn, status: 'inProgress', items: [], error: null } })
      return void runTurn(turn, String(params.input?.[0]?.text ?? ''))
    }
    case 'turn/steer':
      if (!turn || params.expectedTurnId !== turn) return fail('no active turn to steer')
      ok({ turnId: turn })
      return say(turn, `Also noted: ${params.input?.[0]?.text}`)
    case 'turn/interrupt':
      ok({})
      return turn && finish(turn, 'interrupted')
    default:
      return id != null && fail(`unknown method ${method}`)
  }
})
