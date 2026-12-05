# Claude Code integration

How Fleet Pilot drives the locally installed Claude Code CLI, and why. Verified against Claude Code
2.1.331 on Windows 11 (November 2026).

## Interface choice

Claude Code offers three ways to run it:

| Mode | How | Fit for Fleet Pilot |
| --- | --- | --- |
| Interactive TUI | `claude` in a terminal | No: needs a terminal, can't be parsed reliably. |
| One-shot print | `claude -p "prompt" --output-format json` | Partly: no way to answer permission prompts mid-run. |
| **Streaming SDK host** | `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio` | **Yes.** It is the interface the Agent SDK uses. |

Fleet Pilot uses the streaming host mode. Each session is one child process with these flags:

```
claude -p --input-format stream-json --output-format stream-json --verbose
       --replay-user-messages --permission-prompt-tool stdio
       --session-id <uuid> | --resume <uuid>
       [--model <m>] [--permission-mode <mode>] [--effort <level>]
       --append-system-prompt-file <session dir>/instructions.md
       --settings <session dir>/settings.json
       [--max-budget-usd <n>]
```

No separate model API key is needed: the CLI uses whatever authentication Claude Code already has.

## Protocol (newline-delimited JSON)

**Host → CLI (stdin)**

- `{"type":"user","message":{"role":"user","content":"..."}}`: a user turn. With attached images the content is a list of
  blocks instead: one `{"type":"image","source":{"type":"base64","media_type":…,"data":…}}` per image, then the text
  (checked on Claude Code 2.1.331).
- `{"type":"control_request","request_id":"…","request":{"subtype":"initialize"}}`: handshake.
- `{"type":"control_request","request_id":"…","request":{"subtype":"interrupt"}}`: stop the current turn.
- `{"type":"control_response","response":{"subtype":"success","request_id":"…","response":{"behavior":"allow","updatedInput":{…}}}}`: approve a tool call.
- `… "response":{"behavior":"deny","message":"…"}`: reject a tool call; Claude sees the message as the reason.

**CLI → host (stdout)**

- `system/init`: session id, model, cwd, tools.
- `assistant`: content blocks `text`, `thinking`, `tool_use` (with `parent_tool_use_id` for subagents).
- `user`: `tool_result` blocks, or (with `--replay-user-messages`) an echo of a message from stdin
  with `isReplay: true`, sent when Claude starts working on it.
- `result`: end of turn with `subtype`, `is_error`, `result` text, `total_cost_usd`
  (cumulative for the process), `usage`, `num_turns`.
- `control_request` with `subtype: "can_use_tool"`: a **permission prompt**. It carries
  `tool_name`, `input`, `tool_use_id`, an optional `description`, and `permission_suggestions`.
- `system/permission_denied`: a tool call blocked by a deny rule.
- `rate_limit_event`: once a turn, where the signed-in account stands against its plan.
  `rate_limit_info.unifiedWindows` maps a window (`seven_day`, `five_hour`, …) to `utilization`
  (0 to 1), `resetsAt` (Unix seconds) and `status` (`allowed`, `allowed_warning`, `rejected`).
  Older CLIs describe one window at the top level instead (`rateLimitType`, `utilization`). This is
  where the usage bars come from; the plan name comes from `claude auth status` (`planTier`,
  `subscriptionType`). The docs list the event without these fields: they were read off CLI 2.1.331.
- Other control requests (`hook_callback`, …) must still be answered; Fleet Pilot replies with an error.

## Questions, permissions and plans

Everything that needs the developer arrives as `can_use_tool`, which is how the Inbox works
without bypassing Claude Code's permission system:

| tool_name | Inbox kind | Answer |
| --- | --- | --- |
| `AskUserQuestion` | Question | `allow` with `updatedInput.answers = { "<question>": "<answer>" }` |
| `ExitPlanMode` | Plan approval | `allow` to approve, `deny` + feedback to request changes |
| anything else | Permission | `allow` (original input) or `deny` + guidance |

Claude Code's own rules still apply first. Allow rules, the permission mode and managed settings
decide what is asked at all; only real prompts reach the host. This was verified with a live probe:
a `deny` rule blocked `gh pr merge` without asking, and an `ask` rule routed `git push --force` to
the host with `decision_reason_type: "rule"`.

## Git guard

Every session gets a `--settings` file:

- **allow** pushes of the session's own task branch: `git push [-u] origin bug/12-…`, and refspecs
  onto it (`HEAD:bug/12-…`, `fix:refs/heads/bug/12-…`), plus `cp/…` branches from before 0.8. Only
  that exact branch: a branch of the developer's that shares its prefix (`feat/login`) is not covered. An explicit allow rule also keeps auto mode's classifier from
  blocking the push on a shared repository.
- **allow** read-only commands agents chain after a write: `gh pr view/list/checks/diff/status`,
  `gh issue view/list`, `gh run view/list`, `git fetch`. A chained command skips the classifier
  only when every part is allowed (verified: `gh pr close …; gh pr view …` prompted with only the
  close rule, and ran with both).
- **allow** what the developer chose to always allow from a blocked action (`settings.extraAllow`,
  narrow prefixes only, see `shared/commands.ts`). When auto mode's classifier refuses a command, the
  tool result says so; the engine turns that into a `blocked` question in the Inbox. Nothing waits on
  it: allowing sends Claude a message to run the command, and a finished session resumes with the
  new rule. The rules do not always hold for a chained command: `gh pr merge … 2>&1 | tail -3;
  gh pr view …` was refused by the classifier in a session whose settings allowed `gh pr merge`, and
  the same command with the same settings ran when replayed (2.1.335). So when every part of a
  blocked command is covered by the rules (`guardVerdict`, where `2>&1` and `head`/`tail`/`grep`/`wc`
  filters count as covered), the engine sends that message itself, once per command and session.
  With `settings.runBlocked` (on by default) it does the same for any command the classifier files
  under "Destructive or Unwanted Actions" or "Unsanctioned Communication", unless it is critical
  (`isCritical` in `shared/commands.ts`), refused by the rules, or a merge while merging is not
  allowed. Other reasons ("Undermining Oversight", anything about data or credentials) keep the card.
- **allow** the everyday work of a task: `git add`, `git commit`, `gh pr create/comment/review/edit/ready`,
  `gh issue comment`, and, when the session works on a task branch (`shared/model.ts` `isTaskBranch`), pushing the current
  branch (`git push`, `git push [-u] origin HEAD`). Auto mode's classifier refused
  `git add … && git commit … && git push -u origin HEAD` for a CI lock file; with every part
  allowed it is never asked (verified against the CLI: the chain prompted with the old rules and ran
  with these).
- **ask** before `gh pr merge … --admin`, whatever the merge policy.
- **`autoMode`** (auto mode only): prose the classifier reads as rules, merged with its defaults
  (`"$defaults"`). `environment` names the registered GitHub repositories as the developer's own and
  their forks as push destinations for pull request branches; `allow` describes task-branch work,
  pull request upkeep (merging only under the allow policy) and contributor-branch fixes, with the
  limits Claude Code's own `auto-mode critique` asked for. `claude --settings <file> auto-mode config`
  shows the result. Upkeep covers the pull requests the developer's own message links to, in
  whichever repository, and approving a covered pull request's workflow runs that wait for a
  maintainer (not when it changes files under `.github/`): a review session that did that for a
  first-time contributor was blocked as an unwanted action. Not verified against the classifier,
  since that would take a real approval.
- A blocked command with a loop or a condition gets no "Always allow": no prefix rule covers one,
  and `gh api` is never offered as a rule.
- **deny** pushes to `main`/`master`, wherever `main` appears in the push (`origin bug/1-x main`,
  `bug/1-x:main`, `…:refs/heads/main`). Agents work on task branches only.
- **ask** for force pushes and remote branch deletions anywhere in the command (`--force`, `-f`, `+ref`,
  `--delete`, `:<task branch>`).
- **ask** for local git operations that can discard work: `reset --hard`, `clean`, `branch -D`,
  `restore`, `rebase`, `merge`, `stash drop/clear`, `worktree remove`. These land in the Inbox,
  **except in auto mode**: an ask rule always prompts, even in auto mode, so a trial `git merge` in a
  scratch worktree stopped the agent until someone answered. In auto mode Claude Code's classifier
  reviews these instead (it checks for uncommitted work before commands that would discard it).
- **merge policy** (Settings → Pull request merges) for `gh pr merge`:
  - *Allow* (the default): agents land their own PRs, and may close one (`gh pr close`) that
    another PR carried. This is an explicit allow rule, because
    without one auto mode's classifier blocks merges into a shared repository. Verified against the
    CLI: the rule covers `gh pr merge … | tail` and `cd x && gh pr merge …`, but not a command
    that contains `$(…)`, which the classifier still reviews (verified again with the read-only
    rules in place);
  - *Ask*: each merge waits for approval in the Inbox;
  - *Never*: blocked, and you merge from Issues & PRs.

  Every agent merge is logged in the activity feed and the git audit, and triggers a notification.

Matching was verified against the CLI: `*` matches any text including spaces, a trailing `:*` is a
prefix match (so a wildcard rule must never end in `:*`), and deny beats ask beats allow.

The rules are generated per session from the current settings (`engine.gitGuard`). Together with
isolated worktrees on task branches, they enforce the default git rules.

## Session lifecycle

1. The engine creates (or reuses) the task's worktree, composes rules into `instructions.md`, and
   writes `settings.json`.
2. It spawns the CLI below normal priority (Windows children inherit it) without a console
   window, then sends `initialize` and the first user message.
3. Stream events update the transcript, the timeline segments, costs, the Inbox and the git audit.
4. After a turn's `result`, with no pending input, the host closes stdin and the CLI exits cleanly.
   A result only counts once the CLI has echoed the message it answers. Resuming a session that
   was interrupted mid-turn first emits an empty `result` (`num_turns: 0`) for the old turn, before
   our message is picked up; counting it would close stdin while Claude works, and every later
   permission prompt would fail with "Stream closed".
   stdin also stays open while background jobs run (`system/background_tasks_changed` lists them).
   When a job ends, Claude starts a turn on its own (for example to merge once CI is green), and
   that turn may need to ask; stdin closes when a turn ends with nothing left running.
   A message written mid-turn is picked up at Claude's next step and folded into that turn: one
   `result` answers every message echoed before it. Fleet Pilot queues messages sent while a
   session is busy and writes the next one when the turn ends; "Send now" writes it immediately.
   Follow-up messages restart it with `--resume <session id>`, so conversations persist without
   holding a process (and a concurrency slot) open while idle.
5. Stop and pause send `interrupt`, close stdin, and kill the process tree after 5 s if needed.
   Quitting Fleet Pilot kills running agents the same way. The conversation stays resumable.
6. Stall warnings only fire when nothing is running: a foreground command or a background job
   (waiting for CI, say) is silent by design. The session view shows what it is waiting on.

## Accounts and plan limits

- The account in use (`settings.account`) decides what a new process runs under. `default` is
  this computer's own Claude Code sign-in and adds nothing. Any other account passes
  `CLAUDE_CODE_OAUTH_TOKEN`, the one-year token `claude setup-token` prints, which takes
  precedence over the stored sign-in. The config folder is the same, so a conversation started
  under one account resumes under another.
- Tokens are stored sealed (`EngineHooks.seal`: AES-GCM with a key from the system keyring, see `src/main/secret.ts`) in `kv.accountTokens` and
  are never part of `AppState`.
- Usage is attributed to the account the process was started with. Each window is warned about
  once at 80% and once at 95% (`USAGE_WARN_AT`).
- A refusal (`rate_limit_event` with `status: "rejected"`, or an error result matching
  `LIMIT_TEXT` on CLIs that send no event) is not a failure: the session stops, its task is
  paused, and both are remembered in `kv.limited`. Nothing new starts while the account in use is
  limited. Work goes on by itself once that account has room again: after the reset, after the
  developer switches accounts, or at once when `autoSwitchAccount` is on and another account has
  room.
- "Check" on an account runs `claude auth status` and a one-word turn on the smallest model
  (`--no-session-persistence`) to hear its usage.

## Notes and limits

- `--system-prompt-snapshot` (on by default) means a resumed session keeps the rules it started
  with. Fleet Pilot records those rule versions per session.
- `total_cost_usd` and `usage` in `result` are per process, so Fleet Pilot adds them to the
  session's earlier totals when a session is resumed.
- `claude.exe` is a native executable on Windows; for an unusual install, set the CLI path in Settings.
- Implementation: `src/main/engine/claude.ts` (protocol, args, process) and `engine.ts` (lifecycle).
  `tests/fake-claude.mjs` speaks the same protocol for the end-to-end tests.
