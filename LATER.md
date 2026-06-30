# Claude Conductor — deferred features

**Current direction (terminal-driven):** the active flow makes **your Claude Code
session the conductor** — slash commands drive a server that is a coordination + state
store (open goal, stage, git branch, subtask inbox under
`<WORK_DIR>/claude-conductor/goal-history/`; file naming is stable — don't change it).
The **web UI is shelved**, and the server no longer spawns its own conductor/explorer
Agent-SDK sessions for this flow (the `conductor.ts`/`child.ts` + WebSocket/web code
remains in the tree but is dormant). Deferred here:
- **Re-home or retire the web UI** on top of the `/conductor/*` coordination model (or
  delete it).
- **Force-save *other* terminals on goal switch.** The server can't reach into other
  Claude Code terminals, so switching only saves the main session's plan and *parks*
  the previous goal's subtasks (warns you to save/close them). True remote stop would
  need server-managed sessions.
- **Write/Test/Deploy execution** (only the Plan stage is active today): apply a goal's
  snapshotted in-scope changes, run tests, gate deploy.

Everything below predates the pivot; revisit in that light.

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

## The four stages: Plan → Write → Test → Deploy
The long-term shape is a four-stage code-development flow. The **stage machine** is
built: every goal has a stage, advances one step at a time (and can step back), at
most **one goal may be past Plan** at a time (the "advancing slot"), and **Plan→Write
snapshots** the plan into `write-input/` so the Write stage works off a frozen copy
even as planning continues. **Plan** itself is built (whole-repo read, in/out-of-scope
change proposals, "try again — in-scope only"). What's deferred is the **execution**
of Write / Test / Deploy:

## Write/execution phase
- **Folder-scoped writing (the core of Write).** The planner already tracks the
  launch folder as the **write scope** (`SCOPE_DIR`) distinct from the explored
  repo (`REPO_ROOT`). What's deferred is *acting* on it: extend the conductor's
  `canUseTool` (and the explorer's) to actually permit `Write`/`Edit`/`MultiEdit`
  **inside `SCOPE_DIR`** (today writes are still limited to the goal-history
  folder). In-scope changes get applied; **out-of-scope changes are never applied**
  — they stay listed in the changes doc for manual follow-up.
- A review/diff UI with accept/reject per change, and an explicit **apply** step
  (the only place the app would ever write code — opt-in, isolated). Parse the
  changes doc's `In scope` section into structured items to drive it.
- "Promote to writer": hand a finished brief/plan to a code-writing agent
  (single-writer, behind worktrees) so two things never write at once.
- **Test** and **Deploy** stages: run the project's tests against applied in-scope
  changes; gate deploy on green. (Both unspecified for now.)

## Smaller polish
- Persist the live conductor/explorer chat across goal reopen (today only the
  docs persist).
- Persist rejected suggestions so they don't reappear on reopen.
- Run-as-background-service so the app stays up without a terminal.
- Strip now-dead CSS (old tab/diff classes).
- Parallel explorers via git worktrees (drop the strict one-writer constraint
  safely) — only relevant once writing is added.
