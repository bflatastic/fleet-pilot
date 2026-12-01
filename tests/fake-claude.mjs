// Stand-in for `claude -p --input-format stream-json --output-format stream-json`.
// Keywords in the user message drive behaviour: ASK asks an AskUserQuestion and waits for the
// answer, FAIL ends the turn with an error, HANG produces no output until stdin closes, MERGE runs
// `gh pr merge` instead of the test command. Like the real CLI resuming an interrupted session,
// `--resume` first emits an empty result for the earlier turn, before reading any message.
// A message that arrives while ASK waits is echoed and folded into the running turn, like the real
// CLI does mid-turn: one result answers both.
// BLOCKED runs a command that auto mode's classifier refuses, then carries on, like the real CLI.
// BACKGROUND starts a background job and ends the turn; when the job ends (once stdin closes or
// after a short delay), it starts a wake-up turn itself that asks a question, like the real CLI.
// `auth status` answers like a signed-in Max account, and every turn reports weekly usage: 69% used,
// or `USED<n>` percent when the message says so. With CLAUDE_CODE_OAUTH_TOKEN set it is another
// account: no plan named, 7% used (5% when only asked for usage, `--no-session-persistence`), and a
// token starting with `bad` is refused.
// LIMIT (without a token) is the account's weekly limit being used up: Claude refuses the turn.
// With TEXTONLY it says so only in the result, like older CLIs.
// A message that comes with images is a list of blocks; the reply then says what it saw.
// Asked to triage (a message with a Hand-off section), it names #1, #3 and #99 as bugs and #4 and #3
// as feature requests.
import readline from 'node:readline'

const args = process.argv.slice(2)
const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
const weekly = (utilization, status = 'allowed') => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 86400
  return { type: 'rate_limit_event', rate_limit_info: { status, resetsAt, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization, resetsAt, status } } } }
}
if (args[0] === 'auth') {
  console.log(JSON.stringify(token ? { loggedIn: true, authMethod: 'oauth_token' } : { loggedIn: true, authMethod: 'claude.ai', email: 'dev@example.com', subscriptionType: 'max', planTier: 'max_20x' }))
  process.exit(0)
}
if (args.includes('--no-session-persistence')) {
  if (token?.startsWith('bad')) {
    console.error('Invalid bearer token')
    process.exit(1)
  }
  console.log(JSON.stringify(weekly(token ? 0.05 : 0.69)))
  process.exit(0)
}
const i = args.findIndex((a) => a === '--session-id' || a === '--resume')
const session = i >= 0 ? args[i + 1] : ''
const emit = (v) => process.stdout.write(`${JSON.stringify(v)}\n`)
/** A message's words: its content is text, or blocks when images come with it. */
const words = (content) => (typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join(''))
const rl = readline.createInterface({ input: process.stdin })
const lines = rl[Symbol.asyncIterator]()
let cost = 0
const replay = args.includes('--replay-user-messages')
if (args.includes('--resume')) emit({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, total_cost_usd: 0, session_id: session, usage: {} })

async function next() {
  const r = await lines.next()
  return r.done ? null : r.value
}

for (let line = await next(); line != null; line = await next()) {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    continue
  }
  if (msg.type === 'control_request') {
    emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    continue
  }
  if (msg.type !== 'user') continue
  const text = words(msg.message.content)
  if (replay) emit({ type: 'user', message: msg.message, isReplay: true, session_id: session })
  emit({ type: 'system', subtype: 'init', session_id: session, model: 'fake-model', cwd: process.cwd() })
  if (text.includes('HANG')) continue
  if (text.includes('BACKGROUND')) {
    emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Watch CI checks' }] })
    emit({ type: 'result', subtype: 'success', is_error: false, result: 'Watching CI.', num_turns: 1, total_cost_usd: cost, session_id: session, usage: {} })
    await new Promise((r) => setTimeout(r, 300))
    emit({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' })
    emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    // The wake-up turn needs the host to still be listening: it asks before merging.
    emit({ type: 'control_request', request_id: 'req-bg', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'gh pr merge 9 --squash' } } })
    let reply = 'none'
    for (let l = await next(); l != null; l = await next()) {
      const v = JSON.parse(l)
      if (v.type === 'control_response') {
        reply = v.response?.response?.behavior ?? 'none'
        break
      }
    }
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: `CI passed; merge was ${reply}` }] }, parent_tool_use_id: null })
    emit({ type: 'result', subtype: 'success', is_error: false, result: `merge ${reply}`, num_turns: 2, total_cost_usd: cost, session_id: session, usage: {} })
    continue
  }
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Working on: ${text.split('\n')[0]}` }] }, parent_tool_use_id: null })
  const seen = typeof msg.message.content === 'string' ? [] : msg.message.content.filter((b) => b.type === 'image')
  if (seen.length) emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Saw ${seen.map((b) => `${b.source.media_type}, ${Buffer.from(b.source.data, b.source.type).length} bytes`).join('; ')}` }] }, parent_tool_use_id: null })
  if (text.includes('LIMIT') && !token) {
    if (!text.includes('TEXTONLY')) emit(weekly(1, 'rejected'))
    emit({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your weekly limit · resets Mon 12:00am", total_cost_usd: cost, num_turns: 1, session_id: session, usage: {} })
    continue
  }
  if (text.includes('ASK')) {
    emit({
      type: 'control_request',
      request_id: 'req-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: { questions: [{ question: 'Proceed?', header: 'Go', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }] },
      },
    })
    let answer = 'none'
    for (let l = await next(); l != null; l = await next()) {
      const v = JSON.parse(l)
      if (v.type === 'user') {
        if (replay) emit({ type: 'user', message: v.message, isReplay: true, session_id: session })
        emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Also noted: ${words(v.message.content)}` }] }, parent_tool_use_id: null })
        continue
      }
      if (v.type === 'control_response') {
        answer = v.response?.response?.updatedInput?.answers?.['Proceed?'] ?? 'none'
        break
      }
    }
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Answer was ${answer}` }] }, parent_tool_use_id: null })
  }
  const blocked = text.includes('BLOCKED')
  const command = text.includes('MERGE') ? 'gh pr merge 7 --squash' : blocked ? 'cargo publish --dry-run 2>&1 | tail -1' : 'cargo test'
  emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] }, parent_tool_use_id: null })
  const denial = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks, continue working on those.'
  emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', ...(blocked ? { is_error: true, content: denial } : { content: 'test result: ok' }) }] } })
  cost += 0.01
  emit(weekly(token ? 0.07 : Number(/USED(\d+)/.exec(text)?.[1] ?? 69) / 100))
  const failed = text.includes('FAIL')
  emit({
    type: 'result',
    subtype: failed ? 'error_during_execution' : 'success',
    is_error: failed,
    result: failed ? 'it broke' : text.includes('## Hand-off') ? 'Triaged.\n\n**FIX: #1, #3 #99**\nFEATURE: #4 #3' : 'all done',
    total_cost_usd: cost,
    num_turns: 2,
    session_id: session,
    usage: { input_tokens: 10, output_tokens: 20 },
  })
}
