# Gemini integration

How Craft Pilot drives Gemini. Since June 2026 Google's terminal agent is the Antigravity CLI
(`agy`), which replaced the Gemini CLI for personal accounts. Its `agy acp` command is an
[Agent Client Protocol](https://agentclientprotocol.com) (ACP) server, an interface that code editors
use too.

Verified against Antigravity CLI 1.5.20 on Windows: a task with edits, commands and a commit, a
follow-up in the same conversation, a message sent mid-turn, a stop, and rejected commands.
`tests/fake-agy.mjs` is shaped after what that version sent. See "Not yet seen on the real CLI"
for what is left.

## Interface choice

| Mode | How | Fit for Craft Pilot |
| --- | --- | --- |
| Interactive TUI | `agy` in a terminal | No: needs a terminal. |
| Headless | one prompt on the command line | Partly: one prompt per process, and a permission request cannot be answered. |
| **ACP server** | `agy acp` | **Yes.** JSON-RPC 2.0 over stdio: sessions, prompts, permission requests, cancelling. |

Each session is one `agy acp --sandbox` child process holding one ACP session. Sign-in and the
model are the CLI's own (`~/.gemini/antigravity-cli`); Craft Pilot passes neither. Signing in to
the Antigravity app signs the CLI in too; otherwise run `agy` once in a terminal.

## One engine, three drivers

`AcpProcess` (`src/main/engine/acp.ts`) translates ACP into the `Incoming` events and the `Agent`
interface of `claude.ts`, like the Codex driver does. The JSON-RPC plumbing the two share (request
ids, replies, the agent's open requests) is `RpcChild` in `rpc.ts`; ACP messages carry
`"jsonrpc": "2.0"`, Codex's don't.

| Engine | ACP |
| --- | --- |
| start | `initialize` (protocol version 1, form elicitation) → `session/new` (`cwd`, no MCP servers, the composed rules as `_meta.antigravity.systemPrompt.append`) |
| resume | `session/resume` with the session id stored on the session (`Session.thread`); the history is not replayed |
| `init` event | the session response: session id, and the model from its config options |
| `user(text)` | `session/prompt`; one sent while a turn runs takes that turn over. Attached images come before the text as `{type: "image", mimeType, data}` blocks (checked on 1.5.20) |
| `user_replay` | sent with the prompt: ACP has no acknowledgement of its own |
| assistant text | `agent_message_chunk` updates, joined into one message per `messageId` |
| tool call and result | `tool_call` / `tool_call_update`, merged: a call is shown once it runs or asks, and closed when `completed` or `failed` |
| `permission` | `session/request_permission` → answered with the `allow_once` or `reject_once` option |
| question | `elicitation/create` in form mode → shown like AskUserQuestion, answered `{action: "accept", content: {<field>: <value>}}` |
| `permission_cleared` | `$/cancel_request`, or a request still open when its turn ends |
| `result` | the response to the last open `session/prompt` (`end_turn`; `cancelled` after a stop; anything else is an error), with the tokens every prompt of the session reported |
| `interrupt()` | `session/cancel`, and every open request answered as cancelled |
| end of session | stdin EOF: `agy` exits within a second or two (killed after 5 s if it stays) |

**Tool calls.** ACP names a call's kind, not its tool. `execute` becomes a shell command
(`rawInput.CommandLine`, else the title; PowerShell on Windows), `edit`/`delete`/`move` an `Edit`
of the paths in its locations and diffs, `read` a `Read`, `search` a `Grep`, `fetch` a `WebFetch`;
anything else keeps its name. A command that exits with an error is still `completed`: its
`rawOutput.exit_code` marks the result as an error. Its output starts with two timestamp lines,
which are dropped.

**The system prompt** is Antigravity's own extension: it announces
`agentCapabilities._meta.antigravity.systemPrompt.append` and takes the text under the same path
of `session/new`. If an agent does not announce it, the rules go in front of the first message
instead.

**Several prompts in one turn.** A prompt sent while a turn runs takes the turn over: `agy` answers
the earlier prompt at once (`end_turn`) and the later one when the work is done. The turn is over
for the engine when every `session/prompt` has its response. While the turn waits for a permission
or form answer `agy` refuses a new prompt; that one is sent again once the turn ends, as part of
the same turn for the engine.

## Permissions

`agy` asks before every command, with two options: allow once or reject once. `--sandbox` runs a
command in a sandbox unless the agent asks for it to run outside (`rawInput.BypassSandbox`). On
Windows the sandbox has no network and cannot write to the task's folder or the user profile, so
anything that builds, commits in a normal checkout or reaches GitHub is first tried inside, fails,
and is asked again for outside. The agent's own file edits in the task's folder need no approval.

Every request goes through the rules Codex's requests get (`guardRules` / `guardVerdict` in
`engine.ts`):

- A rule forbids the command (a push to the default branch, a merge under "Never"): rejected, with
  the reason as a message.
- The command stays in the sandbox: allowed.
- It leaves the sandbox and the rules allow it (commits, pushes of the task branch, routine `gh`
  commands, what the developer chose to always allow): allowed.
- Anything else that leaves the sandbox is an Inbox card. That includes test and build commands
  that write files.

A rejection ends the agent's turn, so the reason always follows as a prompt that keeps it going.
The permission mode setting does not apply. `agy`'s own modes are left at `default`: its `auto`
mode approves commands outside the sandbox itself (a push to `main` ran without a request), which
would skip the rules above.

The developer's own Antigravity permission rules (`~/.gemini/antigravity-cli/settings.json`) apply
before any of this: what they allow or deny never reaches Craft Pilot.

## What differs from Claude Code

- **Reasons.** A rejection carries no text, so the developer's note follows as a prompt.
- **Usage.** Each prompt response reports its tokens; cached input counts as input, as it does for
  Claude. There is no cost, so spend totals leave Gemini out.
- **Limits and accounts.** Usage bars, limit pauses and account switching are Claude-only. While
  the Claude account is at its limit, queued Gemini tasks still start.
- **Links to open** (`elicitation/create` in URL mode) are declined.
- A session stays with the agent that started it.

## Not yet seen on the real CLI

- A question from the agent (`elicitation/create`): the handling follows the ACP schema only.
- `$/cancel_request`: `agy` did not send one when a turn was cancelled with a request open.
- The sign-in error, and the hint to run `agy` that goes with it.
- The sandbox on macOS and Linux. If a platform has none, a command without `BypassSandbox` would
  run unsandboxed and still be allowed.
