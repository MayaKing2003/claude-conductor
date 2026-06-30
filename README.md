# Claude Conductor

A **terminal-driven planning conductor**. **Your Claude Code session is the
conductor**: slash commands tell it to explore, think, and plan a goal — then post the
result to a small local server that coordinates state across terminals (the open goal,
its stage, its git branch, and a subtask inbox). Subtasks run in *other* Claude Code
terminals and feed their plans back to the main session.

No `ANTHROPIC_API_KEY` needed — the planning is just your normal Claude Code session
(your login). The server is a tiny Node HTTP service on `:4000` that stores state and
relays between terminals; it does **not** run any AI itself.

```
claude-conductor/
  server/            Node coordination + state store (http on :4000)
  .claude/commands/  the slash commands (the whole control surface)
  scripts/           install-commands.sh — `npm run setup` links the commands globally
  web/               Vite + React UI — SHELVED for now (left in the tree, dormant)
```

## Setup

```bash
git clone … && cd claude-conductor
npm install        # also symlinks the slash commands into ~/.claude/commands (postinstall → npm run setup)
```

`npm install` links the commands globally so they work from **any** folder, pointing
back at this clone (no hardcoded paths; `git pull` keeps them current). Re-run
`npm run setup` only if you move the clone or a command is added. `run-conductor` finds
the clone automatically — override with the `CONDUCTOR_DIR` env var if it lives
somewhere unusual.

## How it works

Each slash command is an instruction to whatever Claude Code session runs it, plus a
small HTTP call to the server. The **server never plans** — it tracks:

- the single **open goal** (one at a time; switch freely),
- each goal's **stage** and the **git branch** it was created on,
- which **terminal owns which subtask** (by `CLAUDE_CODE_SESSION_ID`), and
- a per-goal **integration inbox** of subtasks waiting to be folded into the plan.

A goal's plan, suggested subtasks, and each subtask's plan are written to disk by the
agent (see [On-disk layout](#on-disk-layout)); the server reads them on demand.

## Typical flow

```
cd <your project>           # on the git branch you want this goal on
claude                      # open Claude Code — THIS session is the conductor
/run-conductor              # start the server (state store) for this folder

/conductor-goal add OAuth login
#   → this session explores, then writes & prints the plan
#     (## Summary / ## Step-by-step plan / ## Suggested subtasks)
#   refine it by talking to Claude Code normally — it edits the goal doc

# in ANOTHER terminal, same folder:
/conductor-subtask          # take the first suggested subtask and plan it
#   refine, then:
/conductor-subtask-save     # send the subtask plan back to the main goal

# back in the main terminal:
/conductor-integrate        # fold saved subtask plans into the goal plan
```

## Terminal commands

| Command | What it does |
|---|---|
| `/run-conductor [repo]` | Start (or reuse) the **server**. Targets `[repo]`, else the current folder. |
| `/stop-conductor` | Stop the **server** (the whole app). |
| `/conductor-goal <desc>` | Create + open a goal; **this session** explores/plans and writes the goal doc. Records the current git branch. |
| `/conductor-goals` | List goals — stage, git branch, and which is open. |
| `/conductor-open <slug\|title>` | Switch the open goal: saves the current plan first, then checks out the goal's git branch (only if the tree is clean). |
| `/conductor-stage advance\|back` | Move the open goal one step through **Plan → Write → Test → Deploy**. |
| `/conductor-integrate` | Main session: fold saved subtask plans into the open goal's plan. |
| `/conductor-subtasks` | List every subtask still open in a terminal and the goal each is attached to. |
| `/conductor-subtask [desc]` | In another terminal (same folder): plan a subtask. No `[desc]` → take the first suggested subtask. This terminal **owns** it. |
| `/conductor-subtask-save` | Save this terminal's subtask + queue it for the main session to integrate (keep working). |
| `/conductor-close` | Close this terminal's **session**: its subtask if it owns one (save + queue), otherwise the **open goal** (finalize its plan, release the slot). |
| `/conductor-sync` | Refresh this subtask terminal with the parent goal's latest plan (subtasks fork a snapshot, so they don't get live updates). |

Every command wraps a `/conductor/*` HTTP endpoint (see [Dev](#dev)), so it's scriptable
without the slash command too.

## Stages

Each goal has a stage — **Plan → Write → Test → Deploy** — advanced one step at a time
(and steppable back) with `/conductor-stage`. **Only one goal may be past Plan** at a
time. Advancing **Plan→Write** snapshots the current plan into the goal's `write-input/`
folder, so a future Write stage works off a frozen copy even as you keep planning.

**Only the Plan stage is active today** — Write/Test/Deploy are stage labels; their
execution is deferred (see `LATER.md`).

## Subtasks, switching, and ownership

- A subtask is **attached to the goal that's open when `/conductor-subtask` runs**, and
  stays attached for life (its file lives in that goal's folder).
- The terminal that created a subtask **owns** it — `save` / `close` / `sync` act on it
  with no slug needed.
- **Switching the open goal** (`/conductor-open`) saves the *main* session's plan, then
  reports any subtasks still open on the goal you left (it can't reach into those
  terminals to stop them — they keep running and still save to their own goal). Saved
  subtasks queue in their goal's inbox, so reopening that goal surfaces them for
  `/conductor-integrate`.
- **Closing:** `/conductor-close` closes the current session — a subtask terminal closes
  its subtask (save + queue for integration); the main terminal closes the open goal
  (finalize its plan, release the slot). `/stop-conductor` stops the whole server.
- **Known limit:** the open-goal/ownership/inbox state is in-memory, so stopping the
  server loses it (the on-disk plan files survive). Tracked in `LATER.md`.

## On-disk layout

Everything persists under `WORK_DIR` (the folder the server was launched in):

```
<WORK_DIR>/claude-conductor/goal-history/<goal-slug>/
  meta.json            { title, createdAt, stage, branch }
  <goal-slug>.md       the goal plan — ## Summary / ## Step-by-step plan / ## Suggested subtasks
  suggestions.json     suggested subtasks as JSON (drives /conductor-subtask defaults)
  <subtask-slug>.md    a subtask's step-by-step plan (with code-level change ideas)
  write-input/         frozen copy of the plan, captured when the goal advances Plan→Write
  plan/                legacy per-subtask plan files
```

## Dev

```bash
cd ~/code/claude-conductor
WORK_DIR=$PWD/scratch npm run dev:server   # just the coordination server (what the terminal flow needs)
npm run dev                                # server + the (dormant) web UI
( cd server && npx tsc --noEmit )          # typecheck
( cd server && npm test )                  # deterministic structure + coordinator tests

# HTTP — the terminal commands wrap these:
curl localhost:4000/conductor/goals                                           # list goals (+ open flag)
curl -X POST localhost:4000/conductor/goal    -d '{"title":"…","branch":"main"}'   # create + open
curl -X POST localhost:4000/conductor/open    -d '{"slug":"…"}'                    # switch open goal
curl -X POST localhost:4000/conductor/stage   -d '{"dir":"advance"}'               # advance/back open goal
curl -X POST localhost:4000/conductor/subtask -d '{"sessionId":"…"}'               # register subtask (default: first suggestion)
curl -X POST localhost:4000/conductor/subtask/save  -d '{"sessionId":"…"}'         # queue for integration
curl -X POST localhost:4000/conductor/close   -d '{"sessionId":"…"}'               # close this terminal's subtask, else the open goal
curl -X POST localhost:4000/conductor/sync    -d '{"sessionId":"…"}'               # refresh subtask context
curl localhost:4000/conductor/inbox                                           # saved subtasks awaiting integration
curl localhost:4000/conductor/subtasks                                        # all open subtasks
```

### Server source (`server/src/`)
- `index.ts` — HTTP server + the `/conductor/*` routes
- `coordinator.ts` — in-memory open goal / subtask ownership / integration inbox
- `history.ts` — on-disk goal history (meta, docs, suggestions, snapshots)
- `stages.ts` — the stage order + transitions
- `scope.ts` — git repo-root detection
- `conductor.ts` / `child.ts` / `ldtools.ts` / `protocol.ts` + `web/` — **dormant** (the
  prior server-spawned-sessions + web model; kept for reference)

## More
- **LATER.md** — deferred work: Write/Test/Deploy execution, persisting the
  inbox/ownership, a graceful close-goal, and the future of the web UI.
- **DEMO.md** — older guided walkthrough (predates the terminal-driven pivot).
