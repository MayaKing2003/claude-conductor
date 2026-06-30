# Claude Conductor — deferred work

The app is **terminal-driven**: your Claude Code session is the conductor; a small Node
server coordinates state (open goal, stage, git branch, subtask inbox) under
`<WORK_DIR>/claude-conductor/goal-history/` (file naming is stable — don't change it).
Only the **Plan** stage is active. Deferred:

## Persist coordination state across restarts
The open goal, subtask→terminal ownership, and the integration inbox live **in memory**
in `coordinator.ts`, so stopping the server loses them (the on-disk plan files survive).
Persist them (e.g. a small `coordinator.json`, or rebuild the inbox by scanning saved
subtask files) so a restart resumes cleanly.

## Write / Test / Deploy execution
The stage machine is built (ordered transitions, single goal past Plan, Plan→Write
snapshot into `write-input/`). What's deferred is *acting* on a goal past Plan:
- **Write** — apply the plan's code changes within the launch folder (scoped writes),
  ideally with a review/accept step; never touch files outside the goal's scope.
- **Test** — run the project's tests against the applied changes.
- **Deploy** — gate on green, then ship.

## Known limitation: can't force *other* terminals to act
The server can't reach into other Claude Code terminals, so it can't make a subtask
terminal save/stop on demand — subtask terminals save themselves (`/conductor-subtask-save`
/ `/conductor-close`). A goal/subtask only loses unsaved, in-terminal context if you
abandon a terminal without saving. (True remote control would need server-managed
sessions, which this model deliberately avoids.)

## Maybe later
- A visual UI built on top of the `/conductor/*` HTTP API (the prior web UI was removed
  in the terminal-driven pivot).
- Parallel subtasks writing in isolation via git worktrees — only relevant once Write
  execution exists.
