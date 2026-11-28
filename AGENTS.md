# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, …) working on Craft Pilot itself.

## Project

Native Windows desktop app in Rust (egui/eframe 0.37, Tokio, SQLite via rusqlite) that orchestrates
Claude Code sessions, tasks, git worktrees and GitHub issues/PRs. Read `docs/ARCHITECTURE.md`
first, and `docs/CLAUDE_CODE_INTEGRATION.md` before touching `cp-claude` or session logic.

## Commands

```
cargo build                          # builds the app (default member)
cargo run                            # runs Craft Pilot (debug)
cargo test --workspace               # all unit + integration tests
cargo clippy --workspace --all-targets
cargo fmt --all
cargo build --release                # optimized build: target/release/craft-pilot.exe
```

Set `CRAFT_PILOT_DATA=<dir>` to run against a throwaway database and worktree folder.

## Layout and boundaries

- `cp-core`: pure logic only (no I/O). Put queue/rule/status logic here, with tests.
- `cp-store`: SQL only. Add schema changes as a new migration step (bump `user_version`); never
  edit an existing migration.
- `cp-claude`, `cp-git`, `cp-github`, `cp-monitor`: thin wrappers over external tools. Every
  child process uses `cp_core::sys::hide_window`.
- `cp-engine`: the only place that mutates state. All mutations go through the actor
  (`Engine::mutate`) and are persisted before they are shown. Slow work goes in `spawn_blocking`
  and reports back via `Msg`.
- `craft-pilot`: UI only. Pages read `AppState` and push `Command`s through `Ctx`; they never call
  the store, git or gh directly.

## Conventions

- Reuse the design system: `theme.rs` tokens and the `widgets.rs` components (`card`, `pill`,
  `list_row`, `split_row`, `primary_button`, `empty_state`, …). No raw colours or ad-hoc styling
  in pages.
- Every list needs empty, loading and error states.
- GitHub writes and destructive git operations need a confirmation dialog (`Ctx::confirm` or
  `Dialog::Github`).
- Never add a webview, Electron, or a network service dependency.
- Keep frames cheap: no blocking calls, no per-frame allocations of large collections, no locks
  held outside the frame's read guard.
- Test new core logic. Engine behaviour is covered end-to-end by `crates/cp-engine/tests/engine.rs`
  with the fake CLI in `tests/support/fake_claude.rs`; extend the fake when you add protocol
  handling.

## Git

- Never commit directly to `main`. Work on a branch and open a PR.
- Don't merge PRs; the maintainer does.
- Don't rewrite published history or force-push shared branches.
