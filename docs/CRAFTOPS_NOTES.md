# Notes from CraftOps

What CraftOps (`craftops/`, a pnpm monorepo with a Tauri desktop app, an Expo app and a Node
orchestrator) does for pairing, speed and agents, and what Fleet Pilot should take from it.
Read on 2026-12-05. Paths are relative to the CraftOps repository.

**A caution first.** CraftOps has no measurements of speed. Its `docs/REPORT.md` says so
("Performance has no measurements beyond bundle and installer size"), and its tests run against
fakes. Its **demo mode is the default** (`pnpm demo`, and "Try the demo" in the apps). In demo mode
every agent run is a scripted wait: triage 3 s, implement 10 s, review 6 s, CI 20 s
(`packages/test-fixtures/src/demo/ports.ts`). If CraftOps looked fast, demo mode may be why. Its
live defaults are slower than Fleet Pilot's: 2 agents at once, and a full `git fetch` at every stage.

## Pairing

Its flow, which the iPhone app now follows (`mobile/app/pair.tsx`):

- **The QR code.** The desktop draws it with `uqr`, black on white in either theme. It carries
  only the server address and a one-time code, as a URL: `craftops://pair?url=…&code=…`. Fleet
  Pilot's `pairingLink` has the same shape, and `parsePairingLink` reads it back.
- **The code.** It works once, for 10 minutes, and only its hash is stored. The token it is traded
  for is 32 random bytes, also stored as a hash. Fleet Pilot does the same.
- **The scanner.** It is `expo-camera`'s `CameraView`, with the permission asked as the screen
  opens:
  - A ref guard handles the camera reporting the same code many times a second.
  - A success haptic plays on a match.
  - Any other QR code shows "That is not a CraftOps pairing code" and scanning goes on.
  - If the camera is denied, the screen offers "Open Settings" and typing the code instead.
- **One difference.** CraftOps scans, then shows a confirm screen with a "Pair this device" button.
  Fleet Pilot pairs as soon as it scans: the code was just started at the computer by the same
  person, so a second tap adds nothing.
- **Its extras:**
  - The desktop app on the same machine pairs with no code: a key file in the data folder is
    accepted from loopback only.
  - A revoked device's open sockets are re-checked every 60 s.

  Fleet Pilot closes a removed device's stream at once, which is better.

## Why the app feels quick

| | CraftOps | Fleet Pilot |
|---|---|---|
| Transport | REST snapshot, then a WebSocket of numbered change batches | SSE (gzip): the whole state, then patches, at most one a second |
| Reconnect | Sends `lastSeq` and replays what was missed (it keeps 500 batches); otherwise sends a new snapshot | Sends the whole state again (19 MB raw, before gzip) |
| Start-up | The last snapshot is cached (expo-sqlite kv-store) and shown at once, marked stale | Waits for the first event |
| Client state | `useSyncExternalStore` over its own store; unchanged entities keep their identity | The same (`useFleet`, `applyPatch`) |
| Lists | `FlatList` with memo rows; React Compiler on | FlashList with memo rows |
| Optimistic UI | None by design: a control shows "Pausing…" until the server confirms | The same idea ("Stopping…") |

Its sense of speed comes from not waiting: a cached screen at launch and a small catch-up on
reconnect. The rendering is ordinary. Fleet Pilot already matches or beats it on rendering and
state; its gaps are at start-up and reconnect.

## Why its agents look fast

None of it is a trick. Its runs are small and bounded (`packages/agent-adapters`,
`services/orchestrator/src/core`):

- **Models by step** (`packages/contracts/src/policy.ts`):
  - triage on `claude-haiku-5-5`;
  - implement on `claude-sonnet-5-5`;
  - Opus only for "large" issues, and only when allowed (off by default);
  - review on Codex at medium effort.
- **Hard limits per run:** 60 turns, 30 minutes and $5 a task, with a watchdog. Codex has no turn
  limit.
- **A minimal agent.** Claude runs through the Agent SDK with:
  - a plain system prompt;
  - `settingSources: []`, so no CLAUDE.md, hooks, plugins or MCP;
  - three tools for the reviewer (Read, Grep, Glob) and six for the coder;
  - an answer forced into a JSON schema.

  Codex gets `project_doc_max_bytes: 0`, a read-only sandbox for review, and no network. Less to
  load and fewer tools to consider means shorter turns.
- **Review:**
  - A fresh, read-only reviewer each round, on the diff (clipped at 60,000 characters), the issue
    and the check results.
  - It cannot run tests; it judges by the checks it is given.
  - Its verdict is checked against a schema, and an "approve" that lists a blocking finding
    counts as "request changes".
  - It allows 2 revision rounds by default.
- **The coder resumes its own session for a revision**, so the fix starts with its context.
- **Work that is already done isn't redone.** An approved commit is published without an agent,
  and CI is read without an agent slot.

It has no shared build caches, warm pools or shallow clones, and concurrency is 2 by default.

## What Fleet Pilot should borrow, ranked

1. **Bounded runs.** Give each agent run a turn, time and cost limit, as `--max-turns` and a
   watchdog for Claude and a time limit for Codex and Gemini. A run that loops or stalls is the
   slowest thing in a fleet, and Fleet Pilot has no such limit today.
2. **A structured review verdict.** Have the reviewer finish with a small JSON verdict (approve or
   request changes, findings with file, line and severity) instead of `approves(reply)` reading
   its prose. A blocking finding then can't slip through as an approval, and the coder gets a list
   to work through.
3. **Resume on reconnect.** Number the state patches and let `/events` take a last-seen number
   (SSE has `Last-Event-ID` for exactly this). Keep the last few hundred patches; send the whole
   state only when the gap is older. A phone coming back from the background then gets kilobytes,
   not the whole state.
4. **A cached screen at launch.** Save the last state on the iPhone (expo-sqlite kv-store or a
   file), show it at once as "as of 2 min ago", and replace it when the stream connects.
5. **A smaller reviewer.** Give the reviewer the diff, the task and the check results, read-only
   tools, and no project rules or MCP servers it doesn't need. Measure whether rounds get shorter
   before making it the default.
6. **React Compiler in `mobile/`** (`experiments.reactCompiler`), so rows stay cheap without hand
   memoising. Try it, and check FlashList's rows still recycle as they should.
7. **A cheap model for triage.** Workflows can already pick a model, but the built-in "Issue
   triage" workflow ships without one, so it runs on the default. Haiku suits it: it reads issues
   and writes a plan.

Not worth copying:
- Its concurrency of 2.
- A full fetch at every stage.
- The confirm screen after scanning.
- Its 60 s re-check of revoked devices.
