# Architecture

Craft Pilot is a native Windows desktop app (Rust, egui/eframe) that orchestrates Claude Code
sessions across repositories. Everything runs locally: one process, one SQLite file, and child
processes for `claude`, `git` and `gh`.

## Crates

```
crates/
  cp-core      Domain model + pure logic: task queue rules, dependency cycles, duplicate
               detection, status transitions, rule composition and templating. No I/O.
  cp-store     SQLite persistence (rusqlite, WAL). Schema migrations, seed data, CRUD.
  cp-claude    Claude Code CLI integration: stream-json protocol, CLI args, child process
               management (Job Object, low priority, no console window).
  cp-git       git CLI wrapper: repository inspection, worktrees, protected branches, audit log.
  cp-github    gh CLI wrapper: issues, PRs, checks, reviews, and approved write operations.
  cp-monitor   CPU/RAM sampling, including per-session process-tree aggregation.
  cp-engine    The orchestrator: actor, scheduler, session lifecycle, Inbox, GitHub sync,
               rules, notifications, activity log. Exposes Command + AppState.
  craft-pilot  The desktop app: design system, shell, command palette, pages.
```

Dependencies only point downwards: `craft-pilot → cp-engine → {cp-store, cp-claude, cp-git,
cp-github, cp-monitor} → cp-core`. The UI never touches SQLite or child processes directly.

## Runtime model

```
 ┌──────────── UI thread (eframe) ────────────┐        ┌──────── engine thread (tokio) ─────────┐
 │ pages read  Arc<RwLock<AppState>>  ◄────────┼─ write ┤ Engine actor (single owner)            │
 │ pages send  Command  ───────────────────────┼──────► │  ├─ scheduler tick (1 s)               │
 │ request_repaint() ◄─────────────────────────┼─────── │  ├─ ClaudeProcess per live session      │
 └─────────────────────────────────────────────┘        │  ├─ spawn_blocking: git, gh, sampling   │
                                                         │  └─ Store (SQLite)                      │
                                                         └─────────────────────────────────────────┘
```

- **Single writer.** The engine actor owns every mutation. It handles one `Msg` at a time:
  UI commands, process events, blocking-job results, ticks. No locks are held across awaits.
- **Read model.** `AppState` is what the UI renders. The UI takes a read lock for the duration of a
  frame (about a millisecond), and the engine requests a repaint only when something changed.
- **Nothing blocks the UI.** git, gh and process sampling run on blocking threads and report back
  as messages. Folder and file pickers run on their own thread.
- **Persistence first.** Every state change is written to SQLite before it appears in `AppState`.
  On restart, interrupted sessions are marked stopped and their tasks paused, so you can resume them.

## Key flows

**Task → session.** The scheduler picks the next runnable task with `queue::next_runnable`:
approved, dependencies done, a free slot under the concurrency limit, highest priority, then
manual order. It marks the task Running immediately (so the task can't be picked twice), prepares
the worktree on a blocking thread (`git fetch` + `git worktree add -b cp/<id>-<slug>`), composes
rules, and spawns Claude Code. A PR task branches from `refs/craft-pilot/pr-<n>`.

**Questions.** Each `can_use_tool` control request becomes a `Question` row. The session moves to
Waiting, the task to Blocked, the timeline segment to Blocked, and a Windows notification fires.
Answering sends the matching `control_response`. If the session has ended, the question expires.

**Completion.** A `result` records cost and Claude's summary. With no pending input the host closes
stdin; the process exit then decides the session and task outcome (Ended/Completed, or Failed with
stderr). The scheduler fills the freed slot.

**GitHub.** Issues and PRs (with checks and review decisions) refresh every N minutes per repo.
CI, review and conflict changes appear in the activity feed. Write operations (merge, approve,
comment, close) are only sent after a confirmation dialog, and are audited.

## Data model (SQLite)

`projects`, `repos`, `tasks`, `task_deps`, `task_events` (history), `sessions` (including the rule
versions used and the composed instructions), `transcript`, `segments` (timeline stages),
`questions`, `workflows`, `rules`, `rule_versions`, `activity`, `git_audit`, `kv` (settings).
Timestamps are Unix milliseconds. Enums are stored as stable strings.

## Safety model

- Agents work in isolated worktrees on `cp/…` branches; the main checkout is never modified.
- `git worktree add` refuses protected branches. Worktree removal is never forced without
  explicit confirmation, so uncommitted work is preserved.
- Session settings deny `gh pr merge` and pushes to `main`/`master`, and route destructive git
  operations to the Inbox (see `CLAUDE_CODE_INTEGRATION.md`).
- Every git command Craft Pilot runs, and every git/gh command an agent runs, goes to `git_audit`.
- Claude Code's own permission system stays in charge. Craft Pilot is only the place prompts are
  answered.

## Resource management

- Concurrency limit (default 2). Ad-hoc sessions the developer starts explicitly may exceed it;
  the queue never does.
- Agents run at `BELOW_NORMAL_PRIORITY_CLASS`, which their builds inherit, so the desktop stays
  responsive during Rust compiles. `CARGO_BUILD_JOBS` per agent is configurable.
- A kill-on-close Job Object ends agents and their builds if Craft Pilot exits or crashes.
- Stall detection (no output for N minutes while working), session time limits, and a
  `--max-budget-usd` budget per session.

## Extending to more machines

The engine's boundary is message-based: a session is "something that emits `ProcessEvent`s and
accepts JSON lines". A remote worker becomes another producer of `Msg::Proc` events (for example
over SSH or a small worker daemon). The scheduler would then pick a worker as well as a task. Task,
session and segment records already carry everything the UI needs, so adding a `worker` column and
a `Worker` trait in `cp-engine` is additive, not a rewrite. See `ROADMAP.md`.
