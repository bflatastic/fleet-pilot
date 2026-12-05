# Architecture

Fleet Pilot is a desktop app (a Tauri shell, a Node engine in TypeScript, a React + Tailwind CSS +
daisyUI page) that orchestrates
coding-agent sessions (Claude Code, Codex, Gemini) across repositories. Everything runs locally: one
app, one SQLite file, and child processes for the agents' CLIs (`claude`, `codex`, `agy`), `git`
and `gh`. The same interface can be served to the developer's phone.

## Layout

```
src/
  shared/          Types and pure logic used by both processes
    model.ts       Domain model, status labels, settings defaults, question helpers
    api.ts         The main ↔ renderer contract: AppState, Command, Api
    state-patch.ts How the state reaches the pages: only what changed since the last update
    github.ts      gh JSON types, check summaries, write-operation arguments
    rules.ts       Rule composition (global → repo → workflow) and {{templating}}
    attachments.ts Images on a message: how a message names them, and reading them back out
    diff.ts        git's unified diff as files, hunks and numbered lines; the review message
    commands.ts    Shell commands and the permission rules that cover them
    markdown.ts    The Markdown reader behind conversations, results and GitHub text
    panes.ts       Which sessions are shown side by side
  main/            The engine and its server, run under Node
    server.ts      Entry point: the desktop app's sidecar (--desktop), or alone on a server
    paths.ts       Where the data lives on each system (shared by both)
    secret.ts      Token encryption: the keyring's key (desktop) or a key file (server)
    remote.ts      The HTTP server the window and phones use, and the Tailscale link
    engine/
      engine.ts    The orchestrator: scheduler, sessions, Inbox, GitHub sync, rules, activity
      core.ts      Pure queue logic: ordering, dependencies, duplicates, transitions, prompts
      store.ts     SQLite persistence (built-in node:sqlite, WAL)
      claude.ts    Claude Code stream-json protocol, command line, child process; the `Agent` interface
      codex.ts     Codex app-server protocol, translated into the same events (CODEX_INTEGRATION.md)
      acp.ts       Agent Client Protocol (Gemini through `agy acp`), likewise (GEMINI_INTEGRATION.md)
      rpc.ts       JSON-RPC over stdio, shared by those two drivers
      terminal.ts  Shells the developer opens in session folders (node-pty)
      push.ts      Web Push to phone browsers, and Expo push to the iPhone app
      git.ts       git CLI: inspection, worktrees, protected branches, audit log
      github.ts    gh CLI: issues, PRs, checks, approved write operations
      monitor.ts   CPU / memory sampling, including per-session process trees
  renderer/        React UI
    public/        What only the phone page uses: the web app manifest and sw.js (notifications)
    src/lib/       store.ts (state + UI state), format.ts, pages.ts,
                   web-api.ts (`window.api` over HTTP, for the window and the phone page),
                   desktop.ts (the window's native side: dialogs, window buttons, text menu)
    src/components ui.tsx (design system), TitleBar (frameless window chrome), Sidebar (the fleet's
                   pages and every session by repository; on a phone a tab bar, whose More opens
                   it as a sheet), CommandPalette,
                   Dialogs, Toasts, ContextMenu, Markdown, Usage (Claude plan and limits),
                   Attachments (picking images and showing them),
                   Terminal (a session's shell on screen; loaded on demand),
                   Changes (a session's diff, with line comments for the agent)
    src/pages/     One file per page
src-tauri/         The desktop shell (Rust, Tauri 2): window, sidecar, keyring, installer
mobile/           The iPhone app (Expo, React Native): its own package, sharing src/shared (README.md)
tests/             Vitest: core logic, integrations, phone access, and the engine end to end
                   against fake CLIs (fake-claude, fake-codex, fake-agy)
```

**Agents.** The engine talks to every agent through one interface (`Agent` in `claude.ts`). Claude
Code speaks stream-json; Codex (`codex app-server`) and Gemini (`agy acp`) speak JSON-RPC and are
translated into the same events, so the scheduler, the Inbox and the timeline do not know which
agent is running. A task and a session carry their agent. Each driver has its contract in `docs/`.

**Phone access.** With the `remoteAccess` setting on, the server the window uses (`remote.ts`,
on the loopback address only) serves phones too; Tailscale Serve forwards the developer's own
Tailscale address to it. State goes out to them as server-sent events, at most once a second and
only the parts that changed. `web-api.ts` provides `window.api` there as in the window, so the pages are the
same code as in the window, with a phone layout below 768 px: a tab bar under the page, whose More
opens the sidebar as a sheet, and an open detail or session takes the screen. Phones that opt in
get Web Push notifications (`push.ts`, `sw.js`).

**The iPhone app.** `mobile/` is a native app (Expo Router, React Native) over the same HTTP API
and event stream as the phone page. It imports `src/shared` directly (Metro watches that folder;
`@shared/*` in its tsconfig), so it applies the same state patches. It pairs once: Settings →
Phone access → Pair an iPhone (or `server.ts --pair`) shows a six-digit code, good once for ten
minutes, ended after five wrong tries. The app trades it at `POST /api/pair` for a random device
token, kept in the iPhone's Keychain; the engine stores only its SHA-256 (`devices` in kv). The
token, as `Authorization: Bearer`, lets the app send commands without the browser's same-origin
checks; a token that names no device gets 401, and removing a device in Settings closes its event
stream. The app registers an Expo push token through `/api/push`; notifications to it carry the
title and the session's name only, since they pass through Expo's servers.

**Attached images.** An image the developer adds to a message is stored once, as a file in
`<data>/attachments`, and the message names it in Markdown (`![image](attachment:<file>)`). Task
instructions, queued messages and the conversation history are plain text, so they carry their
images without a schema of their own. `Engine.say` turns the names back into images on the way to
the agent, each driver in its CLI's own form, and leaves `[Image #n]` where each one was. The page
loads a stored image from `/attachments/<file>` (the window with its key in the address).

**Reviewing a session.** The Changes tab asks the engine for the diff of the session's folder
(`git.changes`): everything since its branch left the default branch, or only what is uncommitted,
with untracked files as new files. The page parses it (`shared/diff.ts`). A comment on a line stays
in the page until the developer sends them all, as one ordinary message to the agent.

A pull request's diff (`Engine.prDiff`, from `gh pr diff`) is shown with the same file list, read only.

**Handing work over.** A session that is not running can be handed to another agent
(`Engine.handOff`): a new session in the same folder whose first message (`handoffMessage` in
`core.ts`) quotes the first request and the latest exchange that fits. The task follows the work.

**A coder and a reviewer.** A workflow can name who does its work and who reviews it, each an
agent with a model and an effort (`Workflow.coder`, `Workflow.reviewer`, kept as JSON in
`workflows.pipeline`). Tasks in it start with the coder; `Engine.profile` picks the model and effort
a session runs with. With a reviewer, the coder is told to commit but not push. When its turn ends,
`Engine.advanceReview` starts the reviewer in the same folder (Codex read-only) with
`reviewMessage`: review the branch against the default branch and end with `APPROVED` or
`CHANGES REQUESTED`. Findings go back to the coder's session (`fixMessage`) and the reviewer reviews
again in its own conversation, up to `reviewRounds` times; an approval sends the coder
`shipMessage` (push, open the pull request, wait for the checks, land it as the directives say).
When the rounds run out with changes still asked for, nothing unreviewed is pushed: the task waits
(Needs input) on a `review` question in the Inbox (`askReview`), and the developer chooses another
round (`review.limit` grows by one), shipping anyway, or stopping. The question survives a restart,
and the task stays waiting rather than being resumed. Where a task stands is `tasks.review`.

**Many items, one agent.** Issues & PRs can hand the listed issues or pull requests of a repository
(up to `BATCH_MAX`) to one task (`Engine.batchTask`). `digest` in `core.ts` writes them, with their
checks, conflicts, review state and the start of each description, to one Markdown file in
`<data>/digests`, which the agent reads instead of a session and a round of GitHub calls each.
Claude sessions may read that folder (`--add-dir`). Items that already have a task are left out.

**Non-stop work.** A repository can be worked on until the developer stops it
(`AppState.nonStop`, kept in `kv`): each kind, issues and pull requests, names the workflow its
tasks run, or is left alone. Every five seconds `Engine.workNonStop` tops up the queue: while
fewer of these repositories' tasks wait or run than there are agent slots plus one, the next items
(`nextUp` in `core.ts`) become approved tasks. Newest and oldest take turns, pull requests and
issues too, and repositories take turns with each other. An item a task already finished is taken
again only when it changed on GitHub since and half an hour has passed, so a pull request waiting
for a person is not worked on in a loop; drafts are left alone. Such repositories are asked for
new issues and pull requests every two minutes. Stopping lets the tasks already started finish.

**PR Watch.** With the `prWatch` setting on, each GitHub refresh (`Engine.watchPrs`) looks at the
open pull requests a task owns: the one whose head is the task's branch (the agent opened it), or
the one the task was started from, unless it only reviewed it (`pr-review`). The task must be over
(completed or failed) and its session ended by itself; a session the developer stopped, a paused
or cancelled task and a paused queue are left alone. `watchPr` in `core.ts` compares the pull
request with what was seen last (`PrWatchMark`, kept in `kv` as `prWatch`): a failing check run
not failing before (a run is its name and link, so a new push fails anew), mergeability turning
`CONFLICTING`, and comments and reviews newer than the last ones told. Comments come from one
GraphQL request per repository (`github.prNotes`), only for pull requests whose `updatedAt` moved;
`toPrNotes` leaves out the developer's own login (agents use it), bots' comments and approvals. A
change resumes the session with `prWatchMessage` through `sendMessage`, logged in Activity, up to
`PR_WATCH_WAKES` per pull request; the next change after that is logged and notified instead. A
pull request first seen with a session that ended before this run started is taken as it is, so
turning the feature on wakes nobody for old news. Marks of pull requests no longer open are dropped,
and a repository with a watched pull request refreshes every two minutes.

**Triage, then work.** A task in the Issue triage workflow (`WORKFLOW_TRIAGE`) is told to end its
reply with two lines such as `FIX: #12 #15` and `FEATURE: #20`, naming the bugs and the feature
requests clear enough to work on now. When it completes, `Engine.handOnTriage` reads them (`handOn`
in `core.ts`) and imports each named issue that is open as an approved task, bugs in Bug fix
(`WORKFLOW_FIX`) and feature requests in Feature implementation (`WORKFLOW_FEATURE`): one task each,
so each gets its own branch and review and they run side by side. An issue named on both lines goes
to Bug fix. This works for one issue, for a batch task and in non-stop work, where triage then feeds
the work.

**Scheduled scripts.** A repository can have scripts: shell commands the engine runs in its folder
on a schedule, without an agent (`AppState.scripts`, kept in `kv`). The tick starts those that are
due; one runs at most 30 minutes, and the end of its output is kept. A failure is logged and
notified; a success only when it follows a failure. Adding one from a phone needs the
`remoteTerminal` setting, as a script is any command.

**Finding things.** Sessions can be pinned to the top of the list or archived out of it
(`sessions.pinned`, `sessions.archived`); a new message brings an archived one back.  The command palette also searches what was said in any conversation
(`Engine.search`, a `LIKE` over the developer's and the agents' messages) and opens the session at
that message. A session that is not running can also be deleted (`deleteSession`): its
conversation, timeline, questions and waiting messages go; its folder, its branch and the agent's
own record stay on disk.

**The layout.** The window is built around the sessions, as T3 Code is. The sidebar
(`components/Sidebar.tsx`) has the fleet's pages at the top (Ctrl 1…9 follow them), then every
session under its repository (`sessionGroups` in `shared/panes.ts`: pinned, then running, then by
latest activity), then the queue, the Claude usage and Settings. A row is memoised on the session's
own row, which a state patch keeps unchanged until that session changes, so ten busy agents redraw
only their own rows. Its width, whether it is hidden (Ctrl B), and which repositories are folded
are kept in `localStorage` with the rest of the UI state (`lib/store.ts`), as is the open session.
The pages show in the inset panel beside it.

**The open session.** The conversation gets the room: one header row (repository / title, status,
the numbers), the conversation in a centred column, and a message box one line tall that grows with
what is typed. The changes, tool activity and instructions open in a panel on the right (Ctrl D),
over the conversation below 1024 px; the terminal in a drawer under it (Ctrl J). Both are dragged to
size (`ResizeHandle` in `ui.tsx`, which `SplitView` uses too). Ctrl+click in the sidebar opens
sessions side by side. On a phone the session is the whole screen: the tab bar and the browser
page's title bar step aside (`data-chat`, `styles.css`), and the header's menu shows one view at a
time and holds every action. The sidebar is a sheet there (the tab bar's More); the back gesture
closes it before an open detail (both are history entries, `lib/store.ts`).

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
engine's one runtime dependency: it ships beside the engine in the app (scripts/sidecar.mjs).

Dependencies point one way: `renderer → shared ← main`. The renderer never touches SQLite or
child processes; it reads `AppState` and sends `Command`s through `window.api`.

## Runtime model

```
 ┌─ Tauri shell (Rust) ─────────────┐   stdin: keys     ┌──────── engine (Node sidecar) ─────┐
 │ window, notifications, keyring,  │ ────────────────► │ Engine (single writer)             │
 │ single instance, quit            │ ◄──────────────── │  ├─ scheduler tick (1 s)           │
 │ ┌── page (React, WebView) ─────┐ │ stdout: ready,    │  ├─ agent process per live session │
 │ │ useAppState() ◄──────────────┼─┼─ theme, notify ── │  ├─ async git / gh / sampling      │
 │ │ send(Command) ───────────────┼─┼─ HTTP + SSE ────► │  ├─ Store (SQLite)                 │
 │ └──────────────────────────────┘ │  (127.0.0.1)      │  └─ remote.ts: window and phones   │
 └──────────────────────────────────┘                   └────────────────────────────────────┘
```

- **One bridge.** The window talks to the engine as a phone does: commands are POSTed, state and
  transcripts arrive as server-sent events, on this computer only. The shell starts the engine
  (`server.js --desktop`, under the Node it ships as `fleet-pilot-node`), hands it a fresh key on
  stdin and puts the same key in the page before it loads; requests with it may do all the window
  needs (the terminal, scripts, pairing) and get every change at once, while phones get at most
  one update a second. With phone access off, the engine's data is the window's alone. The engine
  asks the shell for what needs the system with lines on stdout (`theme`, `notify`, `reveal`).
- **Quitting.** Closing the window closes the engine's stdin and waits for it to stop, so what
  was running resumes on the next start. If the shell dies, its stdin closes all the same.

- **Single writer.** Node's event loop gives the engine actor semantics: every mutation runs on
  one thread, so it is persisted first and then published. No locks.
- **Read model.** `AppState` is pushed to the renderer as patches (`shared/state-patch.ts`): the
  whole state first, then only the top-level parts that changed. The long lists (sessions, tasks,
  the timeline, questions, activity, git audit) go as changed rows, with their order only when rows
  came, went or moved; a closed timeline row is never compared again. GitHub's lists are turned
  into JSON again only when the engine replaces one (it never edits them in place). A lone change
  goes out within 30 ms; while agents are busy, at most every 250 ms. Parts and rows a patch leaves
  out keep their identity in the renderer.
  Transcripts can be large, so they are fetched on demand and streamed as `transcript` events.
- **Nothing blocks the UI.** git, gh and sampling are async child processes. The renderer only
  renders.
- **With or without a window.** The engine knows nothing of the shell: `server.ts` (`npm run
  server`) runs it under plain Node without `--desktop`, and every browser uses its server. The command line, not a page, decides the settings a
  phone can't change (the terminal).
- **Restart safety.** On startup, sessions that were running are marked stopped and their tasks
  paused, ready to be resumed. With the `resumeOnStart` setting (on by default) they continue by themselves, and
  messages queued for a session are kept.

## Key flows

**Task → session.** The scheduler picks the next runnable task (`core.nextRunnable`): approved,
dependencies done, a free slot under the concurrency limit, highest priority, then manual
order. It marks the task Running immediately, so it can't be picked twice. It then prepares a
worktree (`git fetch` + `git worktree add -b <kind>/<id>-<slug>`, the kind from the workflow:
`bug/`, `feat/`, `docs/`, `chore/`, `test/`, … (`shared/model.ts` `taskBranch`); PR tasks branch
from `refs/fleet-pilot/pr-<n>` onto `pr/<n>-<id>`), composes rules, and starts the task's agent.

**Questions.** Every permission request (Claude Code's `can_use_tool`, an approval from Codex or
Gemini) and every question an agent asks becomes a `Question`. The session moves to
Waiting, the task to Blocked, the timeline segment to Blocked, and a Windows notification fires.
Answering sends the matching `control_response`; if the session has already ended, the
question expires.

**Completion** (Claude Code; the other drivers report the same events). A `result` records cost
and Claude's summary. With no pending input the host
closes stdin and the CLI exits; the exit decides the outcome. Follow-ups resume with `--resume`.

**GitHub.** Issues and PRs (with checks and review state) refresh every N minutes. Changes in
CI, review or conflicts are logged. App-initiated writes (merge, approve, comment, close) only run
after a confirmation dialog and are audited.

## Data model

SQLite tables: `projects`, `repos`, `tasks`, `task_deps`, `task_events`, `sessions` (including
the rule versions used and the composed instructions), `transcript`, `segments`, `questions`,
`workflows` (with the coder and reviewer as JSON), `rules`, `rule_versions`, `activity`,
`git_audit`, `kv` (settings, queued and repeating messages, scheduled scripts, non-stop repositories, usage). Timestamps are Unix milliseconds. Schema changes are numbered steps
(`user_version`), so an older database is brought up to date when it is opened.

The data folder is `%LOCALAPPDATA%\FleetPilot\Fleet Pilot\data` on Windows. The app was called
Craft Pilot before 0.4: a data folder from then (`CraftPilot\Craft Pilot\data`, with
`craft-pilot.db`) is used where it is, so nothing has to be moved.

## Safety model

- Agents work in isolated worktrees on task branches named for the work (`bug/…`, `feat/…`); the
  main checkout is never modified.
- Worktree removal is never forced without explicit confirmation, so uncommitted work is preserved.
- Session permission rules (`engine.gitGuard`):
  - pushes to `main`/`master` are always denied;
  - destructive git operations go to the Inbox for approval;
  - `gh pr merge` follows the **merge policy**: allow (default), ask in the Inbox, or deny.
- Every git and gh command Fleet Pilot runs, and every one an agent runs, is written to `git_audit`.
- The page is sandboxed from Node: it reaches the engine only through its HTTP API, with the
  window's key, under a strict CSP. The window stays on the engine's own address, and external
  links open in the default browser. Account tokens are sealed with a key kept in the system's
  keyring (Credential Manager, Keychain, Secret Service), handed to the engine on stdin, never in
  its environment, which agents inherit.

## Resource management

- Concurrency limit (default 2). Ad-hoc sessions the developer starts explicitly may exceed it;
  the queue never does.
- Agents run below normal priority, which their builds inherit. `CARGO_BUILD_JOBS` is
  configurable per agent. The concurrency limit goes up to the number of cores, so a large server
  can run that many.
- Stall detection, session time limits, and a `--max-budget-usd` budget per session.
- On quit, running agents are killed together with what they started: their process tree on
  Windows (`taskkill /T`), their process group on macOS and Linux (each agent and scheduled script
  starts as the leader of its own). Their conversations stay resumable.
- Per-session CPU and memory come from one CIM query on Windows and `ps` elsewhere.

## Extending to more machines

A session is "something that emits `ProcessEvent`s and accepts JSON lines". A remote worker
becomes another producer of the same events (a small worker daemon over an authenticated
connection), and the scheduler picks a worker as well as a task. The task, session and segment
records already hold everything the UI needs. See `ROADMAP.md`.
