# Codex integration

How Fleet Pilot drives the OpenAI Codex CLI. Verified against Codex CLI 0.172.0 on Windows 11
(November 2026), signed in with ChatGPT: a task that edits and commits, an Inbox approval, a
declined approval, a resumed thread, a message steered into a running turn, and an interrupt.
`tests/fake-codex.mjs` is shaped after what that version sent.

## Interface choice

| Mode | How | Fit for Fleet Pilot |
| --- | --- | --- |
| Interactive TUI | `codex` in a terminal | No: needs a terminal. |
| One-shot | `codex exec --json "prompt"` | Partly: one prompt per process, and an approval request cannot be answered. |
| **App server** | `codex app-server` | **Yes.** JSON-RPC over stdio: threads, turns, approvals, interrupts. |

Each session is one `codex app-server` child process holding one thread. Sign-in and the model are
Codex's own (`~/.codex`); Fleet Pilot passes neither. `codex app-server generate-ts --out <dir>`
prints the exact message types of the installed version.

## One engine, several drivers

The engine knows one vocabulary: the `Incoming` events and the `Agent` interface in
`src/main/engine/claude.ts`. `ClaudeProcess` speaks Claude Code's stream-json; `CodexProcess`
(`src/main/engine/codex.ts`) translates app-server messages into the same events, so sessions,
the Inbox, queued messages, stall detection and the timeline work unchanged.

| Engine | Codex app-server |
| --- | --- |
| start | `initialize` → `initialized` → `thread/start` (`cwd`, `approvalPolicy: on-request`, `sandbox: workspace-write`, `developerInstructions` = the composed rules plus a note about the sandbox) |
| resume | `thread/resume` with the thread id stored on the session (`Session.thread`) |
| `init` event | the thread response: thread id and model |
| `user(text)` | `turn/start`; while a turn runs, `turn/steer` (falls back to `turn/start` if the turn just ended). Attached images follow the text as `{type: "localImage", path}` items (checked on 0.172.0) |
| `user_replay` | the response to `turn/start` / `turn/steer` |
| tool call and result | `item/started` / `item/completed` for `commandExecution`, `fileChange` (shown as `Edit`), `mcpToolCall`, `webSearch` |
| assistant text | `item/completed` for `agentMessage` |
| `permission` | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` → answered `{decision: "accept" \| "decline"}` |
| question | `item/tool/requestUserInput` → shown like AskUserQuestion, answered `{answers: {<id>: {answers: [..]}}}` |
| `permission_cleared` | `serverRequest/resolved` for a request nobody answered (Codex withdrew it) |
| `result` | `turn/completed` (`failed` is an error); tokens from `thread/tokenUsage/updated` |
| `interrupt()` | `turn/interrupt` |
| end of session | stdin EOF; the server exits within a second (killed after 5 s if it doesn't) |

Streamed text deltas are switched off at `initialize` (`optOutNotificationMethods`); every finished
item arrives whole. Command output deltas stay on: they show the agent is alive.

**Commands.** On Windows Codex prints what it runs as a PowerShell call, POSIX-quoted:
`"C:\\…\\powershell.exe" -Command 'git status'`. `shell()` reads the command back out, and only
out of exactly that shape, so the transcript, the Inbox and the command rules see `git status`.

**Tokens.** A thread's totals include its earlier runs. The driver reports what this process used
(the first update's total minus its last request is where the thread stood); the engine adds that
to the session.

## Permissions

Codex runs in its `workspace-write` sandbox: it may write inside the task's folder, and asks
before a command reaches outside it. Outside means the network, and also git's own folder, since
a worktree's index and commits live in the main checkout (passing that folder as a writable root
did not lift this). So `git add`, `git commit`, `git push` and every `gh` command ask.

Fleet Pilot answers those requests with the same rules it hands Claude Code (`guardRules`, also
the source of `gitGuard`'s settings file):

- **allow** → accepted without a card: commits, pushes of the task branch, the routine `gh pr`
  commands, the developer's always-allowed prefixes, and merges when the policy lets agents merge.
- **deny** → declined, with a message: pushes to the default branch, and merges when the policy is
  "Never".
- everything else → an Inbox card: force pushes, destructive local git, merges under "Ask me", and
  any command no rule covers (a build that downloads dependencies, say).

A command is only auto-accepted when every part of it is allowed and it contains no command
substitution, call operator or redirection. The permission mode setting does not apply to Codex.

## What differs from Claude Code

- **Deny reasons.** A decline carries no text, so the developer's note follows as a `turn/steer`.
- **Cost.** Codex reports tokens, not dollars: `costUsd` stays 0 and spend totals leave Codex out.
- **Limits and accounts.** Usage bars, limit pauses and account switching are Claude-only. A Codex
  limit fails the turn with Codex's message. While the Claude account is at its limit, queued Codex
  tasks still start. (Codex does send `account/rateLimits/updated` with every request, with the
  weekly window's `usedPercent` and `resetsAt`; nothing reads it yet.)
- **Wider-permission requests** (`item/permissions/requestApproval`) are answered with an empty
  grant and noted in the transcript; MCP elicitations are declined.
- A session stays with the agent that started it: Codex cannot resume a Claude session or the
  reverse.

## Starting the CLI on Windows

`codex.exe` on PATH is started directly. `npm install -g @openai/codex` installs a `.cmd` shim,
which only a shell can start; `resolveProgram` runs those through `cmd.exe`, quoting arguments
that need it and refusing ones that can't be quoted safely.

## Not yet seen on a real Codex CLI

- `item/tool/requestUserInput`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`
  and MCP elicitations: handled from their published types; none came up in the verification runs.
- A failed turn (`usageLimitExceeded`, sign-in expired).
