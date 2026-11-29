# Gemini integration

How Craft Pilot drives Gemini. Since June 2026 Google's terminal agent is the Antigravity CLI
(`agy`), which replaced the Gemini CLI for personal accounts. Its `agy acp` command is an
[Agent Client Protocol](https://agentclientprotocol.com) (ACP) server, an interface that code editors
use too.

**Not yet run against the real CLI.** The driver follows the published ACP v1 schema and
Antigravity's ACP guide (antigravity.google/docs/cli/acp); `tests/fake-agy.mjs` is shaped after
those, not after a recording. See "Not yet seen on the real CLI" below before relying on a detail.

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
| start | `initialize` (protocol version 1, form elicitation) → `session/new` (`cwd`, no MCP servers, `systemPrompt` = the composed rules, appended) |
| resume | `session/resume` with the session id stored on the session (`Session.thread`) |
| `init` event | the session response: session id, and the model from its config options |
| `user(text)` | `session/prompt`; one sent while a turn runs joins that turn |
| `user_replay` | sent with the prompt: ACP has no acknowledgement of its own |
| assistant text | `agent_message_chunk` updates, joined into one message per `messageId` |
| tool call and result | `tool_call` / `tool_call_update`, merged: a call is shown once it runs or asks, and closed when `completed` or `failed` |
| `permission` | `session/request_permission` → answered with the `allow_once` or `reject_once` option |
| question | `elicitation/create` in form mode → shown like AskUserQuestion, answered `{action: "accept", content: {<field>: <value>}}` |
| `permission_cleared` | `$/cancel_request`, or a request still open when its turn ends |
| `result` | the response to the last open `session/prompt` (`end_turn`; `cancelled` after a stop; anything else is an error) |
| `interrupt()` | `session/cancel`, and every open request answered as cancelled |
| end of session | stdin EOF (killed after 5 s if the server stays) |

**Tool calls.** ACP names a call's kind, not its tool. `execute` becomes a shell command (from
`rawInput.command`, else the title), `edit`/`delete`/`move` an `Edit` of the paths in its locations
and diffs, `read` a `Read`, `search` a `Grep`, `fetch` a `WebFetch`; anything else keeps its title.

**Agents without a system prompt.** If the agent does not advertise `sessionCapabilities.systemPrompt`,
the rules go in front of the first message instead.

**Several prompts in one turn.** The turn is over when every `session/prompt` has its response. A
prompt the agent refuses while a turn runs is sent again once that turn ends, as part of the same
turn for the engine.

## Permissions

`--sandbox` makes commands run inside the task's folder without asking; a command that needs the
network or anything else outside asks first. Those requests get the same answer Codex's do
(`guardRules` / `guardVerdict` in `engine.ts`): commits, pushes of the task branch and routine `gh`
commands are allowed, pushes to the default branch and merges under "Never" are rejected with a
message, and everything else is an Inbox card. The permission mode setting does not apply.

The developer's own Antigravity permission rules (`~/.gemini/antigravity-cli/settings.json`) apply
before any of this: what they allow or deny never reaches Craft Pilot.

## What differs from Claude Code

- **Reasons.** A rejection carries no text, so the developer's note follows as a prompt.
- **Usage.** ACP v1 reports the context window in use (`usage_update`), not tokens spent or cost.
  Nothing is recorded, so a Gemini session shows 0 tokens and spend totals leave Gemini out.
- **Limits and accounts.** Usage bars, limit pauses and account switching are Claude-only. While
  the Claude account is at its limit, queued Gemini tasks still start.
- **Links to open** (`elicitation/create` in URL mode) are declined.
- A session stays with the agent that started it.

## Not yet seen on the real CLI

Everything above, until a verification run. The points most likely to differ:

- where `agy` puts the command of an `execute` call (`rawInput.command` or the title), and whether
  it wraps it in a PowerShell call on Windows as Codex does;
- whether the sandbox asks before `git commit` in a worktree, as Codex's does;
- what a second `session/prompt` returns while a turn runs (steering);
- whether `agy` advertises the system prompt capability, and whether it exits at stdin EOF.
