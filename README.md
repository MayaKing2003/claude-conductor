# Claude Conductor

A **terminal-driven planning conductor**. **Your Claude Code session is the
conductor**: slash commands tell it to explore, think, and plan a goal — then post the
result to a small local server that coordinates state across terminals (the open goal,
its stage, its git branch, and a subtask inbox). Subtasks run in *other* Claude Code
terminals and feed their plans back to the main session.

A **read-only web dashboard** visualizes all goals/subtasks and offers buttons that
*trigger* the commands (no chat). Buttons for instant actions (stage, open, close) hit
the server directly; buttons for *thinking* commands (plan a goal/subtask, integrate)
queue a request that a **`/conductor-watch`** terminal fulfills — the dashboard shows a
thinking animation until it returns.

No `ANTHROPIC_API_KEY` needed — the planning is just your normal Claude Code session
(your login). The server is a tiny Node HTTP service on `:4000` that stores state and
relays between terminals; it does **not** run any AI itself.

```
claude-conductor/
  server/            Node coordination + state store (http on :4000)
  web/               Vite + React read-only dashboard (no chat)
  .claude/commands/  the slash commands (the whole control surface)
  scripts/           install-commands.sh — `npm run setup` links the commands globally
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

- the single **open goal** (one at a time — close it before opening another),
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
| `/conductor-goal <arg>` | Open a goal in **this session** (becomes the **main** terminal; its title is labeled; one open at a time — close the current first). If `<arg>` names an existing goal it **reopens** it (checks out its git branch); otherwise it **creates** a new goal — writes the goal doc with **Current state / Desired state / Step-by-step plan** + suggested subtasks, recording the current branch. |
| `/conductor-goals` | List goals — stage, git branch, and which is open. |
| `/conductor-stage advance\|back` | Move the open goal one step through **Plan → Write → Test → Deploy**. |
| `/conductor-integrate` | Main session: fold saved subtask plans into the open goal's plan. |
| `/conductor-subtasks` | List every subtask still open in a terminal and the goal each is attached to. |
| `/conductor-subtask [arg]` | In a terminal **other than the main one** (same folder): plan a subtask. `[arg]` = an existing subtask title (**reopen** it), a suggested-subtask title (**plan from it**), or a new description; empty → the first unused suggestion. This terminal **owns** it. |
| `/conductor-subtask-save` | Save this terminal's subtask + queue it for the main session to integrate (keep working). |
| `/conductor-close` | Close this terminal's **session**: its subtask if it owns one (save + queue), otherwise the **open goal** (finalize its plan, release the slot). |
| `/conductor-sync` | Refresh this subtask terminal with the parent goal's latest plan (subtasks fork a snapshot, so they don't get live updates). |
| `/conductor-watch` | Drain the **web request queue** in this terminal: poll for queued commands (goal/subtask/integrate), run each locally, post the result. Wrap in `/loop 15s /conductor-watch` to keep watching. |

Every command wraps a `/conductor/*` HTTP endpoint (see [Dev](#dev)), so it's scriptable
without the slash command too.

## Web dashboard

`npm run dev` (or `/run-conductor`) serves a read-only dashboard at the Vite URL
(usually http://localhost:5173). It **polls the server (~2s)** and shows: the goals list
(stage badge, branch, which is open), the selected goal's plan + its subtask docs, and a
bottom **Subtasks** panel — **suggested subtasks** (each with a **Plan** button; planned
ones marked) above the **open subtasks** (header has a **Plan subtask…** button). **No chat.**

Buttons:
- **Instant** (hit the server directly): stage ◀/▶, **Open** (reopen an existing goal),
  **Close goal**.
- **Queued** (need thinking → a `/conductor-watch` terminal): **New goal & plan**,
  **Integrate pending** (toolbar), and **Plan** per suggested subtask / **Plan subtask…**
  (Subtasks panel). The button queues a request and shows a **thinking animation** until
  the watcher posts the result. If nothing is watching, the request just waits (the UI says
  so) — start `/conductor-watch` (or `/loop 15s /conductor-watch`) in a terminal.

## Stages

Each goal has a stage — **Plan → Write → Test → Deploy** — advanced one step at a time
(and steppable back) with `/conductor-stage`. **Only one goal may be past Plan** at a
time. Advancing **Plan→Write** snapshots the current plan into the goal's `write-input/`
folder, so a future Write stage works off a frozen copy even as you keep planning.

**Only the Plan stage is active today** — Write/Test/Deploy are stage labels; their
execution is deferred (see `LATER.md`).

## Goals, subtasks, and ownership

- **One goal open at a time.** To work on another goal, `/conductor-close` the current
  one first, then `/conductor-goal <its title>` to reopen it (or a new description to
  create one). Reopening checks out the goal's recorded git branch (when the tree is clean).
- Run `/conductor-subtask` in a terminal **other than the main one** (the server rejects
  it in the main conductor session). The main terminal's window title is labeled
  `🎼 Conductor (main) — <goal>`; subtask terminals title themselves too.
- A subtask is **attached to the goal that's open when `/conductor-subtask` runs**, and
  stays attached for life (its file lives in that goal's folder).
- The terminal that created a subtask **owns** it — `save` / `close` / `sync` act on it
  with no slug needed.
- **Closing:** `/conductor-close` closes the current session — a subtask terminal closes
  its subtask (save + queue for integration); the main terminal closes the open goal
  (finalize its plan, release the slot). Saved subtasks queue in their goal's inbox, so
  reopening that goal surfaces them for `/conductor-integrate`. `/stop-conductor` stops
  the whole server.
- **Persistence:** the open goal, subtask ownership, integration inbox, and request
  queue are written to `goal-history/.conductor-state.json` and reloaded on restart.

## On-disk layout

Everything persists under `WORK_DIR` (the folder the server was launched in):

```
<WORK_DIR>/claude-conductor/goal-history/<goal-slug>/
  meta.json            { title, createdAt, stage, branch }
  <goal-slug>.md       the goal plan — ## Current state / ## Desired state / ## Step-by-step plan
  suggestions.json     suggested subtasks as JSON (drives /conductor-subtask defaults)
  <subtask-slug>.md    a subtask's step-by-step plan (with code-level change ideas)
  write-input/         frozen copy of the plan, captured when the goal advances Plan→Write
  plan/                legacy per-subtask plan files
```

## Dev

```bash
cd ~/code/claude-conductor
WORK_DIR=$PWD/scratch npm run dev    # server (:4000) + web dashboard (Vite)
npm run dev:server / dev:web         # run just one (optional)
( cd server && npx tsc --noEmit )    # typecheck server
( cd web && npx tsc --noEmit )       # typecheck web
( cd server && npm test )            # structure + coordinator tests

# HTTP — instant state actions:
curl localhost:4000/conductor/goals                                            # list goals (+ open flag)
curl localhost:4000/conductor/goal?slug=…                                      # one goal: doc + subtasks + pending
curl -X POST localhost:4000/conductor/goal    -d '{"title":"…","branch":"main"}'    # reopen if exists, else create
curl -X POST localhost:4000/conductor/stage   -d '{"dir":"advance"}'                # advance/back open goal
curl -X POST localhost:4000/conductor/close   -d '{"sessionId":"…"}'                # close this terminal's subtask, else the open goal
curl localhost:4000/conductor/subtasks                                         # all open subtasks
# request queue (web ↔ /conductor-watch):
curl -X POST localhost:4000/conductor/request -d '{"kind":"subtask","args":{}}'     # queue a command → {id}
curl localhost:4000/conductor/requests?status=pending                          # the watcher's work list
curl localhost:4000/conductor/request?id=req-1                                 # one request's status/result
```

### Server source (`server/src/`)
- `index.ts` — HTTP server + the `/conductor/*` routes (incl. the request queue)
- `coordinator.ts` — open goal / subtask ownership / integration inbox / request queue
  (serialized for persistence to `goal-history/.conductor-state.json`)
- `history.ts` — on-disk goal history (meta, docs, suggestions, snapshots)
- `stages.ts` — the stage order + transitions

`web/src/` — Vite + React dashboard: `App.tsx` (polling + view + buttons), `api.ts`,
`types.ts`, `styles.css`.

## More
- **LATER.md** — deferred work: Write/Test/Deploy execution.
