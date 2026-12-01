# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, …) working on Fleet Pilot itself.

## Project

Electron desktop app in TypeScript: a React + Tailwind CSS + daisyUI renderer, and an engine in
the main process (Node child processes for `claude`, `codex`, `agy`, `git`, `gh`; SQLite via `node:sqlite`). It
orchestrates Claude Code, Codex and Gemini sessions, tasks, git worktrees and GitHub issues/PRs. Read
`docs/ARCHITECTURE.md` first, and `docs/CLAUDE_CODE_INTEGRATION.md` before touching
`src/main/engine/claude.ts` or session logic in `engine.ts`. The other drivers have their own
contracts: `docs/CODEX_INTEGRATION.md` for `codex.ts`, `docs/GEMINI_INTEGRATION.md` for `acp.ts`.

## Commands

```
npm install
npm run dev          # Electron with hot reload
npm test             # Vitest: core, integrations, end-to-end engine
npm run typecheck    # tsc for main/preload/shared and renderer
npm run build        # production bundles in out/
npm run dist         # Windows installer in dist/ (dist:mac, dist:linux on those systems)
npm run server       # after build: the engine and web page without a window (src/main/server.ts)
```

Set `FLEET_PILOT_DATA=<dir>` to run against a throwaway database and worktree folder.

## Boundaries

- `src/shared`: types and pure logic used by both processes. No Node or DOM APIs.
- `src/main/engine`: the only place that mutates state. Persist first (`Store`), then update
  `state` and call `changed()`. Slow work stays async; never block the event loop.
- `src/main/engine/store.ts`: SQL only. Schema changes go in a new migration step (bump
  `user_version`); never edit an existing one. Keep the schema compatible with existing databases.
- `src/renderer`: UI only. Pages read `AppState` and call `send(Command)`; they never reach Node.
- `src/preload`: the typed bridge. Add a channel there and in `shared/api.ts` together.
- Phone access is a second bridge with the same `Api`: `src/main/remote.ts` (HTTP server, loopback
  only, reached through Tailscale Serve) and `src/renderer/src/lib/web-api.ts` (the browser side).
  A new channel goes in both. Phone notifications are Web Push: `src/main/engine/push.ts` encrypts
  and sends, `src/renderer/public/sw.js` shows them, and each phone opts in from its own Settings. Mark controls that need the computer itself (folders, file dialogs)
  with `desktop-only`, and keep pages usable at phone width (`max-md:`).

## UI conventions

- Use daisyUI components and the shared building blocks in `components/ui.tsx` (`Badge`,
  `Card`, `Row`, `SplitView`, `EmptyState`, `Banner`, `Segmented`, …). No ad-hoc colours: use
  theme tokens (`primary`, `base-*`, `text-base-content/60`, …) so both themes work.
- Every list needs empty, loading and error states.
- GitHub writes and destructive git operations need a confirmation dialog (`confirmThen` or a
  `Dialog`).
- Keep renders cheap: derive with `useMemo` when lists are large, and don't add effects that
  could be plain derivations.

## Tests

- Test new pure logic in `tests/core.test.ts`. Integration behaviour (git, store, protocol) goes
  in `tests/integrations.test.ts`.
- Engine behaviour is covered end-to-end by `tests/engine.test.ts` against `tests/fake-claude.mjs`,
  `tests/fake-codex.mjs` and `tests/fake-agy.mjs`; extend the fake when you add protocol handling.

## Git

- Never commit directly to `main`. Work on a branch and open a PR.
- Land your own PR (squash) once the tests, typecheck and build pass and nothing crashes.
- Don't rewrite published history or force-push shared branches.
