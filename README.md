<p align="center"><img src="build/logo.svg" width="72" alt="" /></p>

<h1 align="center">Fleet Pilot</h1>

<p align="center">
  A desktop command center for your coding agents.<br />
  Run Claude Code, Codex and Gemini across your repositories from one window, or from your phone.
</p>

![The Overview page: active sessions, what needs you, the queue, spend and usage](docs/screenshots/overview.png)

Fleet Pilot queues work for coding agents and keeps each one in its own git worktree. You hand out
tasks, answer questions in one inbox, read each agent's diff, and review and merge pull requests,
without juggling terminals, branches and worktrees. Everything runs on your computer: one app, one
SQLite file, and the agent command-line tools you already have.

## Contents

- [Features](#features)
- [Screenshots](#screenshots): [desktop](#desktop), [phone](#phone)
- [Install](#install): [on a server](#on-a-server)
- [Build from source](#build-from-source)
- [How your repositories stay safe](#how-your-repositories-stay-safe)
- [Documentation](#documentation)
- [License](#license)

## Features

**Agents**

- **Three agents, one queue.** Claude Code, Codex and Gemini (through the Antigravity CLI), chosen
  per task or session.
- **Hand-over.** A session that is not running can be handed to another agent, which starts from
  the first request and the latest exchange.
- **Usage and limits.** Your Claude plan and its usage against the weekly and 5-hour limits. The
  queue warns near a limit, pauses at it, and can switch to a second Claude account.
- **A coder and a reviewer.** A workflow can have one agent write the change and another review
  it before anything is pushed, each with its own model and effort. Findings go back until the
  reviewer approves; then the coder pushes, waits for the checks and lands it.
- **Limits you set.** How many agents run at once (default 2), a budget and a time limit per
  session, stall warnings, and low process priority so builds do not freeze your computer.

**Tasks**

- **A persistent queue** with approval, priorities, drag-and-drop order, dependencies, retry and
  history. Closing the app does not cost the work in flight: it continues when the app starts again.
- **Tasks from GitHub.** Turn an issue or a pull request into a task in one click, with protection
  against importing it twice, or hand a whole list to one agent, which reads it from one file.
- **Non-stop work.** Turn it on for a repository and its open issues and pull requests become
  tasks as agents free up, new ones within minutes and the backlog too, until you stop it.
  **Message all** on its banner tells every session it started something at once.
- **PR Watch.** When a pull request an agent opened gets a failing check, a merge conflict, or a
  new review or comment, its session wakes up, is told what changed (check names and links,
  reviewers and what they said) and fixes it. A few times per pull request, then it hands back to you.
- **Triage, then work.** An issue triage ends by naming the bugs and the feature requests clear
  enough to work on, and each becomes a Bug fix or Feature implementation task on its own branch,
  started at once.
- **Scheduled scripts.** Commands that run in a repository on a schedule, without an agent: keeping
  pull request branches up to date, say.
- **Workflows.** Bug fix, feature, PR review, security review, testing, documentation and more.
  Project work and New app come with directives; the others are yours to write.

**Sessions**

- **A chat with each agent.** Markdown, folded tool calls ("Ran 3 commands, read 2 files"), images
  and files you attach (on a phone: from the camera, the photo library or Files), and messages that queue while the agent is busy or repeat on a schedule.
- **Sessions in the sidebar**, grouped by repository, with their status at a glance.
- **Changes.** The session's diff against the default branch, in a panel beside the chat (`Ctrl+D`).
  Comment on lines and send the comments to the agent as one message.
- **A terminal** in the session's folder, in a drawer below the chat (`Ctrl+J`), for what only you
  can do: a login, a password.
- **Side by side.** Two to four sessions next to each other, or a timeline with one lane per session.
- **Find things.** Pin, archive, rename and delete sessions; the command palette (`Ctrl+K`)
  searches every conversation.

**GitHub**

- **Issues and pull requests** of every registered repository in one list, with checks, reviews,
  conflicts, changed files and the diff.
- **Review with an agent, fix with an agent**, then merge, approve, comment or close after you
  confirm.
- **Add repositories from GitHub.** Pick one your `gh` sign-in can reach and Fleet Pilot clones and
  registers it, or point it at a checkout you already have.

**Inbox and rules**

- **One inbox** for everything waiting on you: tasks to approve, agents' questions, permission
  prompts, plan approvals and blocked commands, answered in place.
- **Rules.** Global, repository and workflow directives in Markdown, with versions, templates, a
  preview of what an agent will be told, and import from `CLAUDE.md` or `AGENTS.md`. Every session
  records the rule versions it used.
- **Activity.** A feed of what happened, and an audit log of every `git` and `gh` command the app
  or an agent ran.

**Phone**

- **The same interface on your phone** through [Tailscale](https://tailscale.com), with a phone
  layout: a tab bar (Sessions, Tasks, Issues & PRs, Inbox, and More for the whole sidebar as a
  sheet), full-screen conversations and dialogs as bottom sheets.
- **Notifications** when an agent needs you, a task finishes or a command is blocked.
- Off until you turn it on. The server listens on your computer only; other devices reach it
  through your own Tailscale network.

## Screenshots

The screenshots show made-up projects.

### Desktop

**A session is a chat first.** One row of status above the conversation, and a message box that
grows with what you type.

![An open session: the conversation with an agent, tool calls folded into one line](docs/screenshots/session.png)

**Read what the agent changed.** The diff of the session's branch, with comments on lines that go
back to the agent.

![The Changes tab: a diff of two files](docs/screenshots/changes.png)

**Issues and pull requests across repositories.** Checks, review state and conflicts in the list;
review with an agent or merge from the panel.

![Issues & PRs: a list of pull requests and one open with its checks](docs/screenshots/pull-requests.png)

**One inbox for every decision.** Tasks to approve, questions with their choices, permission prompts.

![The Inbox: tasks to approve and a question from an agent](docs/screenshots/inbox.png)

**The queue.** What needs approval, what is running, what is next, and what each task cost.

![Tasks: the queue in groups, with one task's details](docs/screenshots/tasks.png)

**Sessions side by side.** Answer one agent while you watch another.

![Two sessions next to each other](docs/screenshots/side-by-side.png)

**Timeline.** One lane per session, with what it was doing and where it waited for you.

![The timeline of the last four hours](docs/screenshots/timeline.png)

**Rules.** What your agents are told, by scope, with every version kept.

![Rules: a repository rule with its version history](docs/screenshots/rules.png)

### Phone

<p align="center">
  <img src="docs/screenshots/phone-sessions.png" width="32%" alt="Phone: the list of sessions" />
  <img src="docs/screenshots/phone-chat.png" width="32%" alt="Phone: a conversation on the whole screen" />
  <img src="docs/screenshots/phone-inbox.png" width="32%" alt="Phone: the Inbox" />
</p>

## Install

Fleet Pilot runs on Windows 10 and 11, macOS and Linux, as a desktop app, or on a server with no
desktop at all.

1. Install the tools it drives, and sign in to them:
   - [Git](https://git-scm.com) and the [GitHub CLI](https://cli.github.com) (`gh auth login`)
   - [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude` on PATH)
   - Optional: Codex (`codex`), and the Antigravity CLI (`agy`) for Gemini
2. Download the app for your system from the [releases page](../../releases):
   - **Windows:** `Fleet.Pilot_<version>_x64-setup.exe`. It is not code-signed, so SmartScreen may
     warn on first run: choose "More info", then "Run anyway". Coming from 0.9.2 or earlier (the
     Electron app), the installer closes and removes the old version first; your data stays.
   - **macOS:** the `.dmg` for your Mac (`aarch64` for Apple silicon, `x64` for Intel). It is not
     signed either; after dragging it to Applications, run this once so macOS opens it:
     `xattr -cr "/Applications/Fleet Pilot.app" && codesign --force --deep --sign - "/Applications/Fleet Pilot.app"`
   - **Linux:** the `.AppImage` (`chmod +x`, then run it) or the `.deb` for Debian and Ubuntu
     (`sudo apt install ./<the downloaded file>.deb`).
3. Add a repository, write a task, and approve it.

For phone access, install Tailscale on the computer and the phone, then turn on **Phone access** in
Settings.

Your data (the SQLite database, session files and worktrees) lives in
`%LOCALAPPDATA%\FleetPilot\Fleet Pilot\data` on Windows, `~/Library/Application Support/Fleet Pilot/data`
on macOS and `~/.local/share/fleet-pilot` on Linux (`FLEET_PILOT_DATA` picks another folder). On
Windows, the folder from before 0.4, when the app was called Craft Pilot, keeps being used where
it is.

### On a server

The same engine runs without a window, for a machine with no desktop: a large Linux server can run
as many agents at once as it has cores (Settings → Concurrent agents). You use it from a browser,
on your computer or your phone. It needs Node.js 22.13 or newer, and a compiler for the terminal's
native module (`sudo apt install build-essential python3` on Ubuntu).

```sh
git clone https://github.com/bflatastic/fleet-pilot && cd fleet-pilot
npm ci && npm run build
npm run server                # or: node out/main/server.js
```

Sign in to `gh` and `claude` on the server first (`claude setup-token` gives a token for machines
without a browser). The server listens on this machine only, on port 4747 (`FLEET_PILOT_PORT`
changes it). Reach it in one of two ways:

- **Tailscale:** with Tailscale signed in on the server, it serves the page at
  `https://<server>.<tailnet>.ts.net` to your own devices. Allow your user once with
  `sudo tailscale set --operator=$USER`. `--no-tailscale` leaves Tailscale alone.
- **SSH tunnel:** `ssh -L 4747:localhost:4747 <server>`, then open `http://localhost:4747`.

`--terminal` lets the browser open a session's terminal on the server and add scheduled scripts;
without it both stay off. To keep it running, start it as a systemd service:

```ini
# /etc/systemd/system/fleet-pilot.service
[Unit]
Description=Fleet Pilot
After=network-online.target

[Service]
User=<you>
WorkingDirectory=/home/<you>/fleet-pilot
# Where `which node` points, if not here.
ExecStart=/usr/bin/node out/main/server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then `sudo systemctl enable --now fleet-pilot`. Stopping it ends the agents' current turns; they
continue when it starts again.

## Build from source

Needs Node.js 22.13 or newer, and for the desktop app Rust with
[Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```powershell
npm install
npm run dev        # the app, with hot reload
npm test           # Vitest: core logic, integrations, the engine against fake CLIs
npm run typecheck
npm run dist       # the installer for this system, in src-tauri/target/release/bundle/
npm run server     # after npm run build: the engine and web page without a window
```

Set `FLEET_PILOT_DATA` to a scratch folder while developing, so your real queue does not start
agents, and `FLEET_PILOT_PORT` to a free port if Fleet Pilot is running too. The app ships the
Node that built it, so build with the Node you want it to run on.

Built with Tauri, Node.js, React, TypeScript, Tailwind CSS and daisyUI.

## How your repositories stay safe

- Agents work in isolated git worktrees, each on a branch named for the work: `bug/12-login-crash`,
  `feat/…`, `docs/…`, `chore/…`. Your own checkout is never modified.
- Pushes to `main` or `master` are always denied. Force pushes and deleting remote branches ask
  first, in the Inbox.
- Whether agents may merge their own pull requests is a setting: allowed (the default), ask in the
  Inbox, or never.
- Merging, approving, commenting and closing from the app happen only after you confirm.
- Every `git` and `gh` command the app or an agent runs is written to the audit log.
- A worktree is never removed by force without your confirmation, so uncommitted work is kept.

## Documentation

- [Architecture](docs/ARCHITECTURE.md): how the app is put together.
- [Roadmap](docs/ROADMAP.md): what is done and what is next.
- Agent integrations: [Claude Code](docs/CLAUDE_CODE_INTEGRATION.md),
  [Codex](docs/CODEX_INTEGRATION.md), [Gemini](docs/GEMINI_INTEGRATION.md).
- [AGENTS.md](AGENTS.md): rules for coding agents that work on Fleet Pilot itself.

## License

[MIT](LICENSE)
