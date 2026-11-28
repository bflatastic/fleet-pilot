# CLAUDE.md

Read @AGENTS.md: it is the single source of project rules for all agents.

Claude Code specifics:

- This app *drives* Claude Code. Before changing `crates/cp-claude` or `crates/cp-engine/src/sessions.rs`,
  read `docs/CLAUDE_CODE_INTEGRATION.md`. The stream-json control protocol is the contract.
- After changing protocol handling, run `cargo test -p cp-claude -p cp-engine`. The engine
  integration tests drive the real engine against `cp-fake-claude`.
- To check the UI, run `cargo run` with `CRAFT_PILOT_DATA` pointing at a scratch folder, so your
  real queue doesn't start agents.
