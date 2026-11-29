# Codex integration

How Craft Pilot drives the OpenAI Codex CLI. Written from the published app-server reference and
the protocol types in the Codex repository (November 2026). **Not yet run against a real Codex
CLI**: `tests/fake-codex.mjs` stands in for it. Check the points under "To verify" on a real one.

## Interface choice

| Mode | How | Fit for Craft Pilot |
| --- | --- | --- |
| Interactive TUI | `codex` in a terminal | No: needs a terminal. |
| One-shot | `codex exec --json "prompt"` | Partly: one prompt per process, and an approval request cannot be answered. |
| **App server** | `codex app-server` | **Yes.** JSON-RPC over stdio: threads, turns, approvals, interrupts. |

Each session is one `codex app-server` child process holding one thread. Sign-in and the model are
Codex's own (`~/.codex`); Craft Pilot passes neither.

## One engine, two drivers

The engine knows one vocabulary: the `Incoming` events and the `Agent` interface in
`src/main/engine/claude.ts`. `ClaudeProcess` speaks Claude Code's stream-json; `CodexProcess`
(`src/main/engine/codex.ts`) translates app-server messages into the same events, so sessions,
the Inbox, queued messages, stall detection and the timeline work unchanged.

| Engine | Codex app-server |
| --- | --- |
| start | `initialize` → `initialized` → `thread/start` (`cwd`, `approvalPolicy: on-request`, `sandbox: workspace-write`, `developerInstructions` = the composed rules) |
| resume | `thread/resume` with the thread id stored on the session (`Session.thread`) |
| `init` event | the thread response: thread id and model |
| `user(text)` | `turn/start`; while a turn runs, `turn/steer` (falls back to `turn/start` if the turn just ended) |
| `user_replay` | the response to `turn/start` / `turn/steer` |
| tool call and result | `item/started` / `item/completed` for `commandExecution` (shown as `Bash`), `fileChange` (`Edit`), `mcpToolCall`, `webSearch` |
| assistant text | `item/completed` for `agentMessage` |
| `permission` | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` → answered `{decision: "accept" \| "decline"}` |
| question | `item/tool/requestUserInput` → shown like AskUserQuestion, answered `{answers: {<id>: {answers: [..]}}}` |
| `permission_cleared` | `serverRequest/resolved` for a request nobody answered (Codex withdrew it) |
| `result` | `turn/completed` (`failed` is an error); tokens from `thread/tokenUsage/updated` |
| `interrupt()` | `turn/interrupt` |
| end of session | stdin EOF; the server exits (killed after 5 s if it doesn't) |

Streamed text deltas are switched off at `initialize` (`optOutNotificationMethods`); every finished
item arrives whole. Command output deltas stay on: they show the agent is alive.

## What differs from Claude Code

- **Permissions.** Claude Code gets Craft Pilot's allow/ask/deny rules (`gitGuard`). Codex has its
  own sandbox instead: it works freely inside the task's folder and asks before anything else,
  network access included, so `git push` and `gh` commands arrive in the Inbox. The permission mode
  setting does not apply to it.
- **Merge policy.** "Never" is enforced where Codex asks: a `gh pr merge` approval is declined by
  Craft Pilot itself. "Ask" needs nothing extra (Codex asks). "Agents merge on their own" still asks.
- **Deny reasons.** A decline carries no text, so the developer's note follows as a `turn/steer`.
- **Cost.** Codex reports tokens, not dollars: `costUsd` stays 0 and spend totals leave Codex out.
- **Limits and accounts.** Usage bars, limit pauses and account switching are Claude-only. A Codex
  limit fails the turn with Codex's message. While the Claude account is at its limit, queued Codex
  tasks still start.
- **Wider-permission requests** (`item/permissions/requestApproval`) are answered with an empty
  grant and noted in the transcript; MCP elicitations are declined.
- A session stays with the agent that started it: Codex cannot resume a Claude session or the
  reverse.

## Starting the CLI on Windows

`codex.exe` on PATH is started directly. A CLI that npm installed is a `.cmd` shim, which only a
shell can start; `resolveProgram` runs those through `cmd.exe`, quoting arguments that need it and
refusing ones that can't be quoted safely.

## To verify on a real Codex CLI

- The app server exits at stdin EOF, and a resumed thread accepts `cwd`, `approvalPolicy` and
  `sandbox` again.
- Committing from a git worktree (its `.git` lives in the main checkout): if the sandbox blocks it,
  each commit asks in the Inbox; `turn/start` can then pass a `sandboxPolicy` with that folder as a
  writable root.
- How commands read on Windows (`command` may carry a PowerShell wrapper), which decides whether
  merge and git commands are recognised in the transcript.
- Token totals after `thread/resume` (the driver subtracts what the thread had used before).
- That `{ "permissions": {} }` is accepted as "grant nothing" for a wider-permission request.
