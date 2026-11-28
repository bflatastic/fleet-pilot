# Roadmap

## Done (v0.1)

1. **Application shell and design system.** Warm charcoal/terracotta palette with light and dark
   modes; Windows system fonts (Segoe UI Variable, Sitka, Cascadia, Segoe Fluent Icons);
   collapsible animated sidebar; command palette (Ctrl+K); keyboard shortcuts; toasts; modal
   dialogs; empty, loading and error states.
2. **Repository management.** Folder picker, projects, branches, worktrees (safe and forced
   removal), uncommitted-file count, GitHub remote detection, rules import.
3. **Claude Code session management.** stream-json host mode, start/stop/resume, model,
   permission mode, effort, budget and time limits, cost and token tracking.
4. **Live session output.** Transcript with tool calls and results, live status, a composer for
   follow-ups, and the instructions/rule versions each session used.
5. **Task queue and persistence.** Approval, priorities, drag-and-drop ordering, dependencies with
   cycle checks, duplicate-import prevention, pause/resume/cancel/retry, per-task history,
   pinning a task to a session.
6. **Git worktree integration.** One worktree and branch per task, PR-head checkouts, retries
   reuse the worktree, git guard settings, audit log.
7. **Questions and approval inbox.** AskUserQuestion (single and multi-select, free text),
   permission prompts, plan approvals, answers inline from a session, decision history.
8. **GitHub integration.** Issues and PRs across repos with search and label/author filters,
   checks, review state, conflicts, changed files, reviews, linked issues, agent summaries, and
   one-click "Review with Claude" / "Fix with Claude". Merge, approve, comment and close all
   require confirmation.
9. **Interactive timeline.** Swimlanes, stage segments, question markers, zoom, pan, range
   selection, presets, follow-live.
10. **Rules and workflows.** Global, repository and workflow scopes; Markdown editor; template
    variables; version history with restore; composition preview; CLAUDE.md/AGENTS.md import;
    eight workflow slots (left empty on purpose, for your own directives).

Plus: CPU/RAM monitoring per machine and per session, stall detection, Windows notifications,
and the activity feed.

## Next

- **Your rules.** Fill in the workflow directives (bug fix, PR review, …) with your actual
  development and review rules.
- **Markdown rendering** for Claude's messages and PR bodies (keeping the app free of a webview).
- **Diff viewer** for a task's branch versus its base, before opening a PR.
- **PR creation flow.** Draft the PR from a finished task, then confirm and push.
- **Session search** across transcripts.
- **Saved filters** and bulk actions on Issues & PRs (e.g. "review all open PRs from contributors").

## Later: more machines

- `Worker` trait in `cp-engine` with `LocalWorker` (current behaviour) and `RemoteWorker`.
- A small `cp-worker` daemon that runs Claude Code next to a clone and streams `ProcessEvent`s
  over an authenticated connection.
- A worker column on tasks and sessions; the scheduler picks per-worker slots and resources.
- Build offloading: run heavy `cargo` builds on a build worker while agents stay local.
