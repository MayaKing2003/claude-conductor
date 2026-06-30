# Claude Conductor — deferred features

The focused core is the **read-only data pipeline**: a goal's parent session +
per-subtask explorer sessions (spawned via the Claude Agent SDK), one goal open
at a time per directory, with everything persisted under
`<WORK_DIR>/claude-conductor/goal-history/` (file saving/naming is stable — don't
change it). Everything below is intentionally **not built yet**; revisit when the
core is solid.

## Terminal / session orchestration (mostly infeasible as first described)
- **"Grandparent" terminal session + visible terminals per goal/subtask.** Today
  the SDK already spawns an isolated `claude` process per goal (parent) and per
  subtask (child); they just aren't shown as terminal windows. Surfacing real
  terminal windows is cosmetic and fragile.
  - A browser **cannot** open OS or VSCode terminals (no browser API).
  - The Node server *could* open macOS Terminal windows via `osascript`/`code`,
    but it's hacky and platform-specific.
  - Opening a **VSCode terminal** specifically requires a **VSCode extension**
    (the realistic path if we want this).
  - **Attaching** to an already-running interactive `claude` and piping commands
    in is not supported by any public API.
- **Launch against the current project dir.** Small + doable: a command/alias that
  runs the server with `WORK_DIR=$PWD` (e.g. `cd ~/code/claude-conductor &&
  WORK_DIR=<project> npm run dev`). Could become `/conductor-here`.
- **"New terminal in VSCode" button** → needs the VSCode-extension path above.

## Write/execution phase
- Generate real step-by-step plans + code-change proposals (structured diffs).
- A review/diff UI with accept/reject, and an explicit **apply** step (the only
  place the app would ever write code — opt-in, isolated).
- "Promote to writer": hand a finished brief/plan to a code-writing agent
  (single-writer, behind worktrees) so two things never write at once.

## Smaller polish
- Persist the live conductor/explorer chat across goal reopen (today only the
  docs persist).
- Persist rejected suggestions so they don't reappear on reopen.
- Run-as-background-service so the app stays up without a terminal.
- Strip now-dead CSS (old tab/diff classes).
- Parallel explorers via git worktrees (drop the strict one-writer constraint
  safely) — only relevant once writing is added.
