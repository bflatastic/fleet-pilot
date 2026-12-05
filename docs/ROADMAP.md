# Roadmap

## Done

### Next: Tauri instead of Electron; agents carry on when blocked; pair the iPhone app by scanning; Sessions is a page again

- When Claude Code's safety check blocks a command, the agent is told to run it anyway (Settings →
  Carry on when blocked, on by default). Of 35 blocked actions in three days, all but one were
  allowed by hand: merges written with `$sha`, pushes to a contributor's fork, closing an issue,
  cancelling a run. Critical ones still wait in the Inbox: a force push without a lease, `--admin`
  merges, deleting a repository or release or anything through the API, GitHub sign-in and
  secrets, wiping a drive, anything the classifier files under oversight or data, and a command
  blocked twice. Pushes to main stay blocked.
- The iPhone app opens its camera to pair: point it at the QR code in Settings → Phone access and
  it is connected. Typing the address and code stays as the fallback, and is offered at once when
  the camera is off.
- Swipe a session to pin it, or to stop or archive it; swipe a task to approve, resume or retry
  it, or to pause or cancel it. These are the same actions as the long-press menu.
- `npm run testflight` in `mobile/` builds the app and sends it to TestFlight in one step.
- `docs/CRAFTOPS_NOTES.md`: what CraftOps does for pairing, speed and agents, and what to borrow.
- The session-first layout of v0.9 is undone, in the window and on a phone: the sidebar is the
  list of pages again and the sessions have their own page (list, open session with its tabs,
  side by side, timeline), as in v0.8. What came with it and is not layout stays: every button
  shows the hand cursor. The phone keeps its tab bar.
- The desktop app is a Tauri shell around the same engine, which runs under the Node it ships with.
  It looks and works as before. On Windows the page still renders in Chromium (WebView2, which
  Windows keeps up to date), so it is no faster to use and takes about as much memory; the app is
  much smaller to download and install (a 25 MB installer instead of 125 MB, about 100 MB on disk
  instead of 370 MB), most of it the Node the engine runs on.
- The window talks to the engine as phones do, over HTTP on this computer, with a key only it gets.
  With phone access off, nothing else is served the engine's data.
- Account tokens are sealed with a key in the system's keyring. On Windows, tokens the Electron
  app sealed are read once and sealed again; on macOS and Linux, add an account's token again.
- The installer closes and removes the Electron version first; the data folder stays where it is,
  and running work resumes.

### v0.9.2: the phone's tab bar is back

- On a phone the tab bar is back under the page: Sessions, Tasks, Issues & PRs and Inbox (with the
  count of what waits for you), and More, which opens the whole sidebar as a sheet. It steps aside
  while a session is open. The title bar's menu button is gone.

### v0.9.1: a calmer sidebar; disk cleanup stays in its own folder

- The sidebar gives the sessions the room: the fleet's pages scroll away with them and the
  Sessions heading stays in view. Usage, the queue and Settings are three slim rows at the bottom
  (each usage window's reset time is in its tooltip). Only sessions that run or need you get a
  dot, and repositories without sessions step back. Every button shows the hand cursor.
- Freeing disk space only deletes build output in worktrees under Fleet Pilot's own worktree
  folder. A test server on a copy of the database listed the real app's worktrees, took them for
  idle and deleted the build output of 8 agents that were building.

### v0.9: a session-first layout; an iPhone app; PR Watch; smoother with many agents

- The window is laid out around the sessions, like T3 Code. The sidebar lists every session under
  its repository (a dot for how it is, the time since it last did something, or the word when it
  needs you), with Pin and Archive under the pointer, its menu on a right click, and a **+** per
  repository for a new session there. The fleet's pages sit in a compact list above it, which
  folds into a row of icons. Drag the sidebar's edge to make it wider; Ctrl B hides it.
- An open session gets the whole panel: a one-line header (repository / title, status, numbers),
  the conversation in a centred column and the message box. Its changes, tool activity and
  instructions open in a panel on the right (Ctrl D), its terminal in a drawer below (Ctrl J);
  both can be resized and stay as you left them. Ctrl Shift ] and [ go to the next and previous
  session, and Ctrl Shift N starts one in the open session's repository. The timeline is its own
  page in the fleet list.
- On a phone the menu button in the title bar opens the same sidebar as a sheet (back closes it);
  the tab bar is gone. The Sessions page lists the sessions by repository, and an open session
  still takes the screen, with its views in the header's menu.
- **PR Watch** (Settings → Tasks & pull requests, on by default): when a pull request an agent
  opened or worked on gets a failing check, a merge conflict, or a new review or comment, the
  session behind it wakes up and is told what changed: the failing checks with their links, the
  conflict, and who reviewed or commented with an excerpt. Each change wakes it once; after five
  wakes on one pull request it stops and notifies you. Merged and closed pull requests, paused and
  cancelled tasks, sessions you stopped, reviews of someone else's pull request and your own
  comments (agents comment as you) don't wake anyone, and neither does anything while the queue is
  paused. It rides on the GitHub refresh, which runs every two minutes for a repository while one of
  its pull requests is watched; comments are only read for pull requests GitHub marks as updated.
  Each wake is in Activity.
- **Fleet Pilot for iPhone** (`mobile/`): a native app with the iOS look (glass tab bar, large
  titles, sheets, menus, haptics): Overview, Inbox (questions, plans, permissions, blocked
  actions with their pull request), Sessions with the live conversation and a composer that
  attaches photos, Tasks, Issues & PRs with their actions, Activity and Settings. Pair it from
  Settings → Phone access with a QR code or a six-digit code; remove it there to lock it out. It
  gets notifications through Expo push. Build and install steps are in `mobile/README.md`.
- `npm run server -- --pair` prints a code to pair the iPhone app with a server that has no window.
- Stop, Pause and Cancel show **Stopping…** at once, on the session, its task and the buttons,
  until the agent's process has exited (it can take a few seconds). Approve, Comment and Close on
  GitHub show their own "…ing" while they run, as Merge did.
- Non-stop work no longer counts paused tasks against the agent slots: they hold no agent, so
  four stopped tasks left only six of ten agents working.
- Non-stop work tries a failed issue or pull request once more after the 30-minute cooldown, even
  if nothing changed on GitHub: most failures were the machine's (a full disk, a restart), and
  they left 46 items untouched while only three agents worked. Task branches no longer track the
  base branch, so tasks starting together don't race on `.git/config`.
- Opening Fleet Pilot while it already runs no longer pauses its running tasks. The second launch
  still opened the database before quitting, marked every running task "Interrupted: Fleet Pilot
  was closed" and left them paused for good.
- Smoother with many agents, on the desktop and on a phone. The window got the whole state (19 MB
  with 7 days of timeline) after nearly every change; now it gets only the parts that changed, as
  phones did, and the timeline as new rows only. Updates go out at once, but at most four times a
  second while agents are busy. The Overview, the Sessions page and the timeline no longer search
  every timeline row on each redraw, and an open conversation is laid out again only when it changes.
  Sessions, tasks, questions and activity now go as changed rows too, and GitHub's lists are not
  turned into JSON again unless they changed: an update takes about 20 ms of work instead of 40–60.
- A blocked action in the Inbox shows the pull request or issue its command acts on (checks,
  conflicts, its task; a click opens it) and what Claude said when it stopped.
- A blocked command that your allowed commands cover runs without a card. Claude Code does not
  always apply its allow rules to a chained command (`gh pr merge … 2>&1 | tail -3; gh pr view …`),
  so merges still landed in the Inbox with merging allowed. A command blocked again still gets a card.

### v0.8.1: message all non-stop sessions; phone notifications; allowed commands

- **Message all** on the non-stop banner sends one message to every running session that
  non-stop work started (manual tasks and other sessions are left out). A busy one gets it when it
  finishes what it is doing.
- Phone notifications no longer stop when Fleet Pilot starts before Tailscale is up (at sign-in):
  it looks for its tailnet address again every 30 seconds until it has it. Without it, Apple
  refused every notification.
- Always-allowed commands can be added in Settings, not only from a blocked action in the Inbox,
  under the same rule: a program and one or two words, never `gh api` or a program that runs code.
- Agents look up GitHub accounts (`gh api users/<name>`, `gh api user`) without asking, as reviews
  do to see who opened a pull request. The same call made to write (`-X`, `-f`, `--input`…) asks.

### v0.8: macOS, Linux and servers; branches named for the work

- Fleet Pilot runs on macOS (a `.dmg` for Apple silicon and Intel) and Linux (`.AppImage` and
  `.deb`), built by GitHub Actions for each release, which also tests every change on both.
- A server with no desktop runs the same engine without a window (`npm run server`) and is used
  from a browser, through Tailscale or an SSH tunnel. With as many agents as it has cores, a large
  server can work through far more at once.
- On macOS and Linux, stopping an agent also ends everything it started (builds, test runs), and
  each session's CPU and memory are measured as on Windows.
- Task branches say what the work is instead of starting with `cp/`: `bug/12-login-crash` for a
  bug fix, `feat/…` for a feature or new app, `docs/…`, `chore/…`, `test/…`, `security/…`,
  `triage/…`, `work/…`, `pr/<number>-<id>` for a pull request's, and `task/…` otherwise. Tasks
  already on a `cp/…` branch keep it.
- An agent pushes its own task branch without asking, and only that one: a branch of yours that
  shares a prefix (`feat/login`) is left to the usual checks.
- Files of any kind can be attached to a message, up to 20 MB, as well as images: the paperclip,
  paste or drop. On a phone the paperclip offers the camera, the photo library and Files. The
  agent gets the file's path and reads it with its own tools; the message shows it by name.
- When a reviewer still asks for changes after the last review round, the task no longer fails: it
  waits in the Inbox with the findings, and you choose another round, ship anyway, or stop. The
  notification says the review needs you.

### v0.7.3: phone navigation

- Tapping a phone notification opens the session it is about, whether Fleet Pilot was open or not.
- Running sessions keep their place in the list while they work (newest started first), so one
  can be tapped while many are busy.
- The phone's tab bar starts with Sessions, then Tasks, Issues & PRs and Inbox.

### v0.7.2: a notifications menu on phones

- On a phone, what needs you no longer pops up over the page: it waits behind a bell in the title
  bar, which counts what is new. A tap on an entry opens its session or task. Toasts for your own
  actions still show.
- An agent's build and test commands no longer pop up when they pass or fail: they stay in
  Activity. A merge GitHub could not name is told by its session, not the raw command.

### v0.7.1: more agents at once

- Concurrent agents goes up to the number of CPU cores (at least 16), instead of stopping at 8.
- Work non-stop starts issues on Issue triage, so bug reports and feature requests each go to
  the workflow that fits them.

### v0.7: triage, then work

- An issue triage ends by naming the bugs and feature requests clear enough to work on, and each
  becomes a Bug fix or Feature implementation task that starts at once. With non-stop work on Issue
  triage, triaged issues go straight on to be worked on.

### v0.6: non-stop work

- A repository can be worked on non-stop (Issues & PRs → Work non-stop): its open issues and pull
  requests become tasks as agents free up, newest and oldest in turns, until you stop it. New ones
  are found within two minutes. An item already worked on is taken again only when it changes on
  GitHub, and drafts are left alone.

### v0.5: a coder and a reviewer, batch tasks, scheduled scripts

- A workflow can name who does its work and who reviews it, each an agent with its own model and
  effort: Claude codes at medium effort, say, and Codex reviews. The reviewer reviews the commits
  before anything is pushed; its findings go back to the coder until it approves, and then the
  coder pushes, waits for the checks and lands the change. Set it with the button next to a
  workflow on the Rules page.
- One agent for many items: Issues & PRs hands the listed issues or pull requests of a repository
  to one task, which reads them all from one file instead of a session each.
- Scheduled scripts: a repository can run commands on a schedule, without an agent, such as a
  script that brings pull request branches up to date.

### v0.4: three agents, phone access, a chat-first session

The app is now called **Fleet Pilot** (it was Craft Pilot). Data from before the rename is used
where it is. The installer installs it as a new app, so uninstall Craft Pilot afterwards.

#### Agents

- Tasks and sessions run with Codex and Gemini (Antigravity CLI) as well as Claude Code, chosen per
  task. A session that is not running can be handed over to another agent, which starts from the
  first request and the latest exchange.
- The Claude plan and its usage against the weekly and 5-hour limits are shown on the Overview. The
  queue warns near a limit, pauses at it, and can switch to a second Claude account.
- Two workflows come with directives: Project work (find out where a project stands, then continue
  it) and New app (start a repository from a description).
- Images can be attached to messages, tasks, sessions and new apps: a button, paste, or drag and drop.

#### Sessions

- An open session is a chat first: one row above the conversation and a message box that grows with
  what is typed. On a phone it takes the whole screen, with the other views and every action in the
  header's menu. In the window, a button hides the session list.
- Two to four sessions side by side.
- A terminal in each session's folder, for what only you can do (a login, a password). From a phone
  it works only with a setting that the phone cannot change.
- Changes: the session's diff, with comments on lines that go to the agent as one message. Pull
  requests show their diff too, read only.
- Sessions can be renamed, pinned, archived and deleted, and the command palette searches every conversation.
- Right-click menus on sessions, tasks, repositories, pull requests and rules.
- The conversation is quieter: your messages are bubbles on the right, and a turn that went well
  ends with one faint line.
- A message can repeat on a schedule (every 30 minutes to 24 hours), for a recurring check.

#### Housekeeping

- Free disk space: deletes build output from the worktrees of tasks no agent is working in, on
  request or by itself below a limit.
- Review sessions can approve waiting CI runs and cover linked pull requests.

#### Earlier in this release

- Agents are no longer stopped at everyday steps in auto mode: committing, pushing the task branch
  and pull request commands are allowed outright, and Claude Code's check is told which repositories
  and steps are expected (its `autoMode` settings). A merge with `--admin` asks first.
- Phone notifications: a phone running Fleet Pilot from its Home Screen can switch on notifications
  (Settings → This device) and is told when Claude needs you, a task finishes or an action is blocked.
- Settings shows which build is running: version, commit and build time.
- Spend at a glance: the Overview shows what sessions cost today and over seven days, and each task
  shows its cost so far.
- Issues & PRs lists every open pull request (up to 1000 per repository), not just the 100 most
  recent: the rest arrive in light form and load their details when opened. The list shows 100 rows
  at a time; search and filters cover all of them.
- Toasts are for what needs you. Notes about pull requests changing state (failing checks,
  conflicts) stay in Activity and on Issues & PRs instead of popping up.
- Closing Fleet Pilot no longer costs the work in flight: when it starts again, interrupted tasks
  and sessions continue by themselves (a setting), and messages queued for a session are kept.
- Claude's messages, task results, plans and GitHub descriptions render their Markdown (headings,
  lists, tables, code, links) instead of showing raw asterisks and backticks.
- A command Claude Code's auto mode blocks becomes an Inbox card: allow and retry, always allow
  that kind of command (listed and removable in Settings), or dismiss.
- Turning phone access on sets up the Tailscale link by itself (no terminal command) and shows the
  address; Tailscale is found even when it is not on PATH.
- The open session takes 70% of the Sessions page, with its header on two short rows, so the
  conversation has most of the room. Switching sessions no longer makes the message box jump.
- Toasts dock in the sidebar above the queue card instead of covering the message box (on a phone,
  under the title bar).
- Phone access: Settings can serve the same UI to your own devices through Tailscale, with a phone
  layout: tab bar, full-screen details that slide in, the system back gesture to close them, and
  dialogs as bottom sheets. The server listens on this computer only; see
  `src/main/remote.ts`.
- With "Agents merge on their own", `gh pr merge` and `gh pr close` are explicitly allowed, so auto
  mode no longer blocks them on shared repositories.
- In auto mode, local git commands (`merge`, `rebase`, `reset --hard`, …) no longer wait in the
  Inbox; Claude Code's own check reviews them. Force pushes still ask and pushes to main stay blocked.
- Messages to a busy session queue, like in Claude Code, and go out when the turn ends; each has
  "Send now" to steer the running turn, and can be removed. No more "send again in a moment".
- Sessions waiting on a background job (say, `gh pr checks --watch`) are shown as waiting on it,
  not "Stalled?", and stay reachable, so the turn Claude starts when the job ends can still ask.
- Resuming an interrupted session no longer cuts Claude off from the Inbox ("Stream closed").
- Agents push their `cp/…` task branches without asking; pushes naming main stay blocked and force
  pushes and remote deletions still ask, wherever they appear in the command.
- The Conversation view collapses each run of tool calls into one line ("Ran 3 commands, read 2
  files") that expands on click; Tool activity keeps the full detail.

### v0.3: simpler flow, new look, GitHub repositories

#### Add repositories from GitHub

- **Add repository** lists every repo the `gh` account can reach, with search, owner filters and
  paste-a-URL. The chosen repo is cloned with `gh repo clone` into the clone folder (default
  `Documents\GitHub`, configurable) and registered; an existing checkout there is reused.
- Text fields show focus as a thin teal border instead of a heavy outline.

#### Polish

- Agents run in Claude Code's auto mode by default, so they stop asking before each command; the
  git guard still blocks pushes to main and asks before destructive git.
- An open session (and every other detail panel) takes at least half the page.
- Dropdown menus stand out from the surface behind them, open selects use the quiet focus style,
  and long notifications wrap inside their box.

#### Gradient theme

- Near-black neutral surfaces. The content panel has a soft neutral top light, cards
  lift slightly toward the top with a hairline top edge, and primary buttons have a gentle sheen.
- Quieter chrome: sentence-case section labels, grey sidebar icons, and a softer active item.
- Tighter, consistent spacing: a 44px header bar on every page (icon, title, context, 28px
  controls), 28px sidebar rows, 16px card padding, and 6px / 10px / 12px corners for controls,
  cards and the content panel.
- The logo is the two-tone arrowhead alone, with no tile behind it.
- Scrolling areas run to the panel edges, so content scrolls out under the header line and at the
  panel bottom instead of being clipped short of them.

#### Simpler flow

- Nine pages instead of eleven: Timeline is a view of Sessions, and the Resources limits live in
  Settings (machine load stays on Overview).
- The Inbox is the one place for decisions: tasks awaiting approval appear there with one-click
  Approve, and its badge counts them.
- Settings save as you change them; `updateSettings` takes a patch, so concurrent edits never
  overwrite each other.
- Accessibility: theme-aware secondary text that meets WCAG AA contrast in both themes, visible
  keyboard focus, row actions revealed on focus as well as hover, and reduced-motion support.

### v0.2: Electron + daisyUI

- Rewritten in TypeScript on Electron, with a React + Tailwind CSS + daisyUI interface: neutral
  grey surfaces with a teal accent, dark by default with a light theme. Figtree and JetBrains Mono
  are bundled.
- Frameless window with a custom title bar (sidebar toggle, command palette, theme, and window
  controls), plus a content panel inset on the window chrome.
- The engine is a direct port of the Rust actor, with the same SQLite schema. Existing data,
  rules and rule versions carry over.
- **Merge policy setting.** Agents may merge their own PRs (default), ask in the Inbox first, or
  never merge. Agent merges are logged and notified.
- Packaged with electron-builder (`npm run dist`).

### v0.1: Rust + egui (superseded)

1. Application shell and design system: palette, typography, collapsible sidebar, command
   palette (Ctrl+K), shortcuts, toasts, dialogs, and empty/loading/error states.
2. Repository management: projects, branches, worktrees (safe and forced removal), GitHub
   remote detection, rules import.
3. Claude Code session management: stream-json host mode, start/stop/resume, model and
   permission mode, budget and time limits, cost and token tracking.
4. Live session output: transcript, tool calls and results, a follow-up composer, and the rule
   versions each session used.
5. Task queue and persistence: approval, priorities, drag-and-drop ordering, dependencies with
   cycle checks, duplicate-import prevention, pause/resume/cancel/retry, history, pinning a task
   to a session.
6. Git worktree integration: one worktree and branch per task, PR-head checkouts, git guard
   settings, audit log.
7. Questions and approval inbox: AskUserQuestion (single and multi-select, free text),
   permission prompts, plan approvals, decision history.
8. GitHub integration: issues and PRs across repos with filters, checks, reviews, conflicts,
   files, agent summaries, Review/Fix with Claude, and confirmed write operations.
9. Interactive timeline: swimlanes, stage segments, question markers, zoom, pan, range
   selection, presets, follow-live.
10. Rules and workflows: scopes, Markdown editor, template variables, version history with
    restore, composition preview, CLAUDE.md/AGENTS.md import.

## Next

- PR creation flow from a finished task.
- Saved filters on Issues & PRs.
- Auto-update and code signing for the installer.

## Later: more machines

- A `Worker` interface in the engine, with the current local behaviour as `LocalWorker`.
- A small worker daemon that runs Claude Code next to a clone and streams `ProcessEvent`s over an
  authenticated connection.
- A worker column on tasks and sessions, with per-worker slots and resources.
- Offloading heavy builds to a build worker.
