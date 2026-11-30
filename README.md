# Craft Pilot

A desktop command center for running several coding-agent sessions (Claude Code, Codex, Gemini)
across repositories. Queue
tasks, review and merge pull requests, fix issues, and answer agent questions from one window,
without juggling terminals, branches and worktrees.

Built with Electron, React, TypeScript, Tailwind CSS and daisyUI, with a local SQLite database.
Near-black neutrals lit by subtle gradients, a teal accent and a custom title bar; dark mode by default.

## What it does

- **Overview.** Active sessions, things that need you, queue, failures, open PRs, CPU/RAM.
- **Inbox.** Everything waiting on you: tasks to approve, plus questions, permission prompts and
  plan approvals from every session, answered in place.
- **Activity.** A feed of everything that happened, plus an audit log of every git and gh command.
- **Issues & PRs.** Every registered repo in one list, with checks, reviews, conflicts, changed
  files and agent summaries. **Review with Claude** / **Fix with Claude** in one click; merge,
  approve, comment and close after you confirm.
- **Tasks.** A persistent queue with approval, priorities, drag-and-drop order, dependencies,
  retry, history, and duplicate-import protection.
- **Sessions.** A chat with each agent: live output, tool activity, the diff with line comments, a
  terminal in the session's folder, follow-ups (with resume), cost and tokens, and the exact rule
  versions each session used. Two to four sessions fit side by side. Switch to **Timeline** for one swimlane per
  session with stages and question markers; zoom, pan, range selection and follow-live.
- **Repositories.** Pick a repository from GitHub (yours or an organization's) and Craft Pilot
  clones and registers it, or point it at a checkout you already have.
- **Rules.** Global, repository and workflow Markdown rules with versions, templates, a composition
  preview, and CLAUDE.md / AGENTS.md import.
- **Phone access.** The same interface on your own phone through Tailscale, with notifications when
  an agent needs you. Off until you turn it on in Settings.
- **Settings.** Agent options, merge policy, and agent limits: concurrency (default 2), build
  jobs, low priority, stall warnings, time and budget. Changes save as you make them.

`Ctrl+1` … `Ctrl+9` jump to the pages in sidebar order; `Ctrl+K` opens the command palette.

Agents always work in isolated git worktrees on `cp/…` branches and can't push to `main`.
Destructive git operations need your approval in the Inbox. Whether agents may merge their own
PRs is a setting: allowed by default, ask in the Inbox, or never. Every agent merge is logged.

## Requirements

- Windows 10/11
- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and signed in (`claude` on PATH).
  Codex (`codex`) and Gemini through the Antigravity CLI (`agy`) are optional.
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

## License

[MIT](LICENSE)
