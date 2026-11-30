# Architecture

Craft Pilot is an Electron desktop app (TypeScript, React, Tailwind CSS + daisyUI) that orchestrates
Claude Code sessions across repositories. Everything runs locally: one app, one SQLite file, and
child processes for `claude`, `git` and `gh`.

## Layout

```
src/
  shared/          Types and pure logic used by both processes
    model.ts       Domain model, status labels, settings defaults, question helpers
    api.ts         The main ↔ renderer contract: AppState, Command, Api
    github.ts      gh JSON types, check summaries, write-operation arguments
    rules.ts       Rule composition (global → repo → workflow) and {{templating}}
    attachments.ts Images on a message: how a message names them, and reading them back out
    diff.ts        git's unified diff as files, hunks and numbered lines; the review message
  main/            Electron main process
    index.ts       Window, IPC handlers, native dialogs and notifications
    engine/
      engine.ts    The orchestrator: scheduler, sessions, Inbox, GitHub sync, rules, activity
      core.ts      Pure queue logic: ordering, dependencies, duplicates, transitions, prompts
      store.ts     SQLite persistence (built-in node:sqlite, WAL)
      claude.ts    Claude Code stream-json protocol, command line, child process; the `Agent` interface
      codex.ts     Codex app-server protocol, translated into the same events (CODEX_INTEGRATION.md)
      acp.ts       Agent Client Protocol (Gemini through `agy acp`), likewise (GEMINI_INTEGRATION.md)
      rpc.ts       JSON-RPC over stdio, shared by those two drivers
      terminal.ts  Shells the developer opens in session folders (node-pty)
      git.ts       git CLI: inspection, worktrees, protected branches, audit log
      github.ts    gh CLI: issues, PRs, checks, approved write operations
      monitor.ts   CPU / memory sampling, including per-session process trees
  preload/         contextBridge: the typed `window.api`
  renderer/        React UI
    src/lib/       store.ts (state + UI state), format.ts, pages.ts
    src/components ui.tsx (design system), TitleBar (frameless window chrome), CommandPalette,
                   Dialogs, Toasts, Attachments (picking images and showing them),
                   Terminal (a session's shell on screen; loaded on demand),
                   Changes (a session's diff, with line comments for the agent)
    src/pages/     One file per page
tests/             Vitest: core logic, integrations, end-to-end engine with a fake CLI
```

**Attached images.** An image the developer adds to a message is stored once, as a file in
`<data>/attachments`, and the message names it in Markdown (`![image](attachment:<file>)`). Task
instructions, queued messages and the conversation history are plain text, so they carry their
images without a schema of their own. `Engine.say` turns the names back into images on the way to
the agent, each driver in its CLI's own form, and leaves `[Image #n]` where each one was. The window
loads a stored image as `attachment:<file>`, the phone as `/attachments/<file>`.

**Reviewing a session.** The Changes tab asks the engine for the diff of the session's folder
(`git.changes`): everything since its branch left the default branch, or only what is uncommitted,
with untracked files as new files. The page parses it (`shared/diff.ts`). A comment on a line stays
in the page until the developer sends them all, as one ordinary message to the agent.

A pull request's diff (`Engine.prDiff`, from `gh pr diff`) is shown with the same file list, read only.

**Handing work over.** A session that is not running can be handed to another agent
(`Engine.handOff`): a new session in the same folder whose first message (`handoffMessage` in
`core.ts`) quotes the first request and the latest exchange that fits. The task follows the work.

**Finding things.** Sessions can be pinned to the top of the list or archived out of it
(`sessions.pinned`, `sessions.archived`); a new message brings an archived one back.  The command palette also searches what was said in any conversation
(`Engine.search`, a `LIKE` over the developer's and the agents' messages) and opens the session at
that message. A session that is not running can also be deleted (`deleteSession`): its
conversation, timeline, questions and waiting messages go; its folder, its branch and the agent's
own record stay on disk.

**The open session.** The conversation gets the room: one row above it (title, status, the
numbers), and a message box one line tall that grows with what is typed. On a phone it is the whole
screen: the tab bar and the browser page's title bar step aside (`data-chat`, `styles.css`), and
the other views and every action are in the header's menu. In the window, a button in the header
hides the session list (`sessionsFull`, kept in `localStorage`).

**Right-click menus.** What can be done to a row is one list of `Action`s (`lib/store.ts`), built
by a function per kind (`sessionMenu`, `taskMenu`, `githubMenu`, `repoActions`). The detail panel
shows the list as buttons (`ActionButtons`) and a right click on the row shows it as a menu
(`Row`'s `menu`, drawn once by `ContextMenu.tsx`), so the two cannot drift apart. A long press
opens it on Android. On text, the desktop window shows the native cut, copy and paste menu
(`context-menu` in `main/index.ts`).

**Disk space.** Agents' builds fill the worktree drive. The engine measures it once a minute
(`AppState.disk`) and the UI warns below 10 GB. `Engine.freeSpace` deletes build output from the
worktrees of tasks no agent is working in: folders named like build output (`target`,
`node_modules`, …) that git ignores, found with `git ls-files --ignored`. Tracked files, new files
and other ignored ones such as `.env` stay, and the developer's own checkouts are never touched. It
runs on request, or by itself below the `freeSpaceBelowGb` setting.

**Session terminals.** The Terminal tab of a session is a real shell on the computer
(`engine/terminal.ts`, a pseudo-terminal from node-pty) in the session's folder or the repository's
own checkout. It is for what only the developer can do: a command that asks for a password, a login.
What is typed and printed there goes to the shell and the page only, never to an agent or the
history. A shell outlives the page: its output is numbered, so a page that opens it later shows what
it missed once. A command in an agent's message gets a button that types it into the terminal
without running it. Over phone access the terminal works only with the `remoteTerminal` setting on,
which the phone itself cannot change (`remote.ts` drops it from a settings change). node-pty is the
app's one runtime dependency: it ships prebuilt and is unpacked from the archive when packaged.

Dependencies point one way: `renderer → shared ← main`. The renderer never touches SQLite or
child processes; it reads `AppState` and sends `Command`s through `window.api`.

## Runtime model

```
 ┌──────── renderer (React) ─────────┐  state (coalesced)  ┌──────── main process ─────────────┐
 │ useAppState() ◄───────────────────┼──────────────────── │ Engine (single writer)            │
 │ send(Command) ────────────────────┼────────────────────►│  ├─ scheduler tick (1 s)           │
 │ transcript(id) / onTranscript ◄───┼──────────────────── │  ├─ agent process per live session │
 └───────────────────────────────────┘   ipcMain/Renderer  │  ├─ async git / gh / sampling      │
                                                           │  └─ Store (SQLite)                 │
                                                           └────────────────────────────────────┘
```

- **Single writer.** Node's event loop gives the engine actor semantics: every mutation runs on
  one thread, so it is persisted first and then published. No locks.
- **Read model.** `AppState` is pushed to the renderer, coalesced to at most one update per
  30 ms. Transcripts can be large, so they are fetched on demand and streamed as
  `transcript` events.
- **Nothing blocks the UI.** git, gh and sampling are async child processes. The renderer only
  renders.
- **Restart safety.** On startup, sessions that were running are marked stopped and their tasks
  paused, ready to be resumed.

## Key flows

**Task → session.** The scheduler picks the next runnable task (`core.nextRunnable`): approved,
dependencies done, a free slot under the concurrency limit, highest priority, then manual
order. It marks the task Running immediately, so it can't be picked twice. It then prepares a
worktree (`git fetch` + `git worktree add -b cp/<id>-<slug>`; PR tasks branch from
`refs/craft-pilot/pr-<n>`), composes rules, and spawns Claude Code.

**Questions.** Every `can_use_tool` control request becomes a `Question`. The session moves to
Waiting, the task to Blocked, the timeline segment to Blocked, and a Windows notification fires.
Answering sends the matching `control_response`; if the session has already ended, the
question expires.

**Completion.** A `result` records cost and Claude's summary. With no pending input the host
closes stdin and the CLI exits; the exit decides the outcome. Follow-ups resume with `--resume`.

**GitHub.** Issues and PRs (with checks and review state) refresh every N minutes. Changes in
CI, review or conflicts are logged. App-initiated writes (merge, approve, comment, close) only run
after a confirmation dialog and are audited.

## Data model

SQLite tables: `projects`, `repos`, `tasks`, `task_deps`, `task_events`, `sessions` (including
the rule versions used and the composed instructions), `transcript`, `segments`, `questions`,
`workflows`, `rules`, `rule_versions`, `activity`, `git_audit`, `kv` (settings). Timestamps are
Unix milliseconds. The schema is unchanged from 0.1 (Rust), and the app opens the same database
file on Windows (`%LOCALAPPDATA%\CraftPilot\Craft Pilot\data`).

## Safety model

- Agents work in isolated worktrees on `cp/…` branches; the main checkout is never modified.
- Worktree removal is never forced without explicit confirmation, so uncommitted work is preserved.
- Session permission rules (`engine.gitGuard`):
  - pushes to `main`/`master` are always denied;
  - destructive git operations go to the Inbox for approval;
  - `gh pr merge` follows the **merge policy**: allow (default), ask in the Inbox, or deny.
- Every git and gh command Craft Pilot runs, and every one an agent runs, is written to `git_audit`.
- The renderer is sandboxed from Node: context isolation, a typed preload bridge, a strict CSP,
  and external links open in the default browser.

## Resource management

- Concurrency limit (default 2). Ad-hoc sessions the developer starts explicitly may exceed it;
  the queue never does.
- Agents run below normal priority, which their builds inherit on Windows. `CARGO_BUILD_JOBS` is
  configurable per agent.
- Stall detection, session time limits, and a `--max-budget-usd` budget per session.
- On quit, running agents are killed together with their process trees (`taskkill /T`). Their
  conversations stay resumable.

## Extending to more machines

A session is "something that emits `ProcessEvent`s and accepts JSON lines". A remote worker
becomes another producer of the same events (a small worker daemon over an authenticated
connection), and the scheduler picks a worker as well as a task. The task, session and segment
records already hold everything the UI needs. See `ROADMAP.md`.
