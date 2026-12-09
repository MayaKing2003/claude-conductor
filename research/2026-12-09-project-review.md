# tam: where it stands, and what to do next (2026-12-09)

Size: ~6.5k lines of source, ~4.3k lines of tests (180 tests, 29 files), 10 schema
migrations, 14 unmerged branches (19 commits ahead of `main`).

## Strongest parts

1. **The core idea and data model.** "A task outlives its sessions" is clear,
   differentiated, and the design follows from it: checkpoints, brief, handoffs,
   history, chains, relay-readiness. Every later feature (drift, verify, why, inbox,
   land, other agents) was cheap *because* this model was right. This is the thing to
   protect and explain.
2. **Real integration with Claude Code, now confirmed end to end.** Hooks + per-launch
   MCP config, with nothing installed globally. A real `claude -p` run today exercised
   every hook and both MCP tools.
3. **Engineering hygiene.**
   - Every feature has tests, including tmux integration on a private socket and fake
     agent/gh stand-ins.
   - One `npm run check` gate, typed core, append-only migrations.
   - The sidebar polls cheaply: 0.5 ms per load at 300 tasks.
4. **Ideas nobody else has, together.** Verified checkpoints, `tam why`, drift
   snapshots, executable chains, and "since you last looked" all ride on the same
   record. That is a real story for a demo or write-up.

## Weakest parts

1. **Almost no real-world use.**
   - All 10 expansion features were built in one day against stand-ins.
   - The interactive flow (folder-trust prompt, permission prompts, a long session) has
     not been exercised by a person since the alpha.
   - Codex/Gemini are unverified. *Biggest risk.*
2. **Merge debt.** 14 stacked branches on top of `main`. Each is fine on its own, but
   nothing is merged, so `main` doesn't show the project's real state. One bad rebase
   away from pain.
3. **No bug-hunt pass on the 8.x work.** The 6.x/7.x work got two find-bugs reviews; the
   8.x features (8 branches, ~2k lines) got none. Likely rough edges:
   - `tam verify` timeouts with child processes;
   - same-millisecond timestamps in "news";
   - landing from a dirty parent;
   - chains firing from several processes at once.
4. **Feature sprawl vs. discoverability.**
   - ~25 commands now. The sidebar's `App.tsx` is ~760 lines and growing.
   - README lists features faster than a new user can absorb them.
   - There's no "first 5 minutes" path.
5. **Install story.** It runs TypeScript through tsx from a clone (`private: true`), so
   nobody else can try it with one command. The hook handler costs ~80 ms per event
   because of tsx startup.
6. **Demo assets are stale.** `demo/captures/` predate the modern look and every 8.x
   feature.

## What to concentrate on next (in order)

1. **Dogfood for a week (highest value).** Use tam for this project's own work, following
   `docs/real-world-testing.md`. Keep a running list of friction. Everything below should
   be re-prioritized by what you find.
2. **Bug-hunt the 8.x branches, then merge the stack.** Run a find-bugs review over
   `main..8.8-tracker-bridge`, fix what it finds, then merge into `main` (one PR per
   branch, or one squash per theme). This pays off the merge debt before it compounds.
3. **Ship context relay, step A then B** (see `2026-12-09-context-relay.md`). It's the
   most "tam-native" next feature, it solves a pain every Claude Code user has, and it
   uses only existing parts.
4. **Make it installable.**
   - Bundle with esbuild into one JS file, which also cuts hook latency from ~80 ms to
     ~20 ms.
   - Drop `private`, publish to npm as `tam-agents` (or similar), and make
     `npx tam-agents` work.
5. **A 5-minute onboarding path.**
   - `tam init` with a guided first task.
   - A shorter README that leads with one story, not a feature list. Move the full
     command list to `docs/commands.md`.
   - A 90-second screen recording.
6. **Themes** (see `2026-12-09-themes.md`): small, visible, personal; good polish once
   1–3 are done.
7. **Later.** `tam run --loop`; checking Codex/Gemini against the real CLIs; splitting
   `App.tsx` into components/hooks before adding more sidebar features; a usability test
   with 2–3 classmates.

What *not* to do next: more features before 1–2. Each one added now increases the
cost of the merge and the surface for bugs nobody has seen yet.
