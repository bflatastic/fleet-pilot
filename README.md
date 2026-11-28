# Craft Pilot

A desktop command center for running several Claude Code sessions across repositories. Queue
tasks, review and merge pull requests, fix issues, and answer agent questions from one window,
without juggling terminals, branches and worktrees.

Built with Electron, React, TypeScript, Tailwind CSS and daisyUI, with a local SQLite database.
Neutral greys with a teal accent and a custom title bar; dark mode by default.

## What it does

- **Overview.** Active sessions, things that need you, queue, failures, open PRs, CPU/RAM.
- **Timeline.** One swimlane per session with execution stages and question markers; zoom, pan,
  range selection and follow-live.
- **Tasks.** A persistent queue with approval, priorities, drag-and-drop order, dependencies,
  retry, history, and duplicate-import protection.
- **Sessions.** Live Claude Code output, tool activity, follow-ups (with resume), cost and tokens,
  and the exact rule versions each session used.
- **Issues & PRs.** Every registered repo in one list, with checks, reviews, conflicts, changed
  files and agent summaries. **Review with Claude** / **Fix with Claude** in one click; merge,
  approve, comment and close after you confirm.
- **Inbox.** Questions, permission prompts and plan approvals from every session, answered in place.
- **Rules.** Global, repository and workflow Markdown rules with versions, templates, a composition
  preview, and CLAUDE.md / AGENTS.md import.
- **Resources.** Concurrency (default 2), build jobs, low-priority agents, stall warnings, time and
  budget limits.
- **Activity.** A feed of everything that happened, plus an audit log of every git and gh command.

Agents always work in isolated git worktrees on `cp/…` branches and can't push to `main`.
Destructive git operations need your approval in the Inbox. Whether agents may merge their own
PRs is a setting: allowed by default, ask in the Inbox, or never. Every agent merge is logged.

## Requirements

- Windows 10/11
- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and signed in (`claude` on PATH)
- Git, and the GitHub CLI signed in (`gh auth login`)
- Node.js 22.12+ to build

## Develop

```powershell
npm install
npm run dev
```

Data (SQLite database, session files, worktrees) lives in `%LOCALAPPDATA%\CraftPilot\Craft Pilot\data`,
the same folder as 0.1, so existing tasks and rules carry over. Set `CRAFT_PILOT_DATA` to use a
different folder.

## Test and package

```powershell
npm test
npm run typecheck
npm run dist
```

`npm run dist` writes a Windows installer to `dist/`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/CLAUDE_CODE_INTEGRATION.md](docs/CLAUDE_CODE_INTEGRATION.md),
[docs/ROADMAP.md](docs/ROADMAP.md) and [AGENTS.md](AGENTS.md).
