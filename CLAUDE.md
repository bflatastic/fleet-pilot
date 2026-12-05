# CLAUDE.md

Read @AGENTS.md: it is the single source of project rules for all agents.

Claude Code specifics:

- This app *drives* Claude Code. Before changing `src/main/engine/claude.ts` or session handling in
  `src/main/engine/engine.ts`, read `docs/CLAUDE_CODE_INTEGRATION.md`. The stream-json control
  protocol is the contract.
- After changing protocol handling, run `npm test`. `tests/engine.test.ts` drives the real engine
  against `tests/fake-claude.mjs`.
- To check the UI, run `npm run dev` with `FLEET_PILOT_DATA` pointing at a scratch folder, so your
  real queue doesn't start agents, and `FLEET_PILOT_PORT` at a free port (the dev page's proxy uses
  it too).
