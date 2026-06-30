# Claude Conductor

A **conductor + read-only explorers** workflow with **persistent, reloadable
goals**. You drive deep, multi-thread understanding of a codebase without ever
modifying it. Built on the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) — no
`ANTHROPIC_API_KEY` needed (it reuses your Claude Code login).

```
claude-conductor/
  server/            Node + Agent SDK (http + ws on :4000)
  web/               Vite + React UI
  .claude/commands/  slash commands (run-/stop-conductor, conductor-goal/-subtask)
  scripts/           install-commands.sh — `npm run setup` links the commands globally
```

## What it does
- **Home page** lists every goal in this session's history.
- A **goal** has a persistent, interactive conductor session that researches it
  (read-only) and drafts a plan with suggested subtasks.
- **Subtasks** are concurrent read-only explorers; **Close** writes a full summary
  to disk and feeds it back to the conductor.
- **Save plan** (per subtask or the whole goal) writes a focused plan file.
- **Light / Dark / Light Pink / Dark Pink** themes (header dropdown).
- One goal is open at a time. **Close** writes the goal's final summary; **reopen**
  later to resume.

Nothing here writes your code (yet). The conductor writes only inside the active
goal's history folder; explorers write only their own brief.

**Scope.** Launch the conductor in a folder inside a repo: the planner **explores
the whole repo** (read-only — the repo root is auto-detected via `.git`) but treats
that **launch folder as the write scope**. When it proposes code changes (**Suggest
code changes** / `/conductor-changes`), they're split into **in scope** (inside the
folder — applicable here) and **out of scope** (elsewhere in the repo — shown for
the plan, never applied by the conductor). **Try again — in-scope only**
(`/conductor-changes in-scope`) re-plans an approach confined to the folder. Actually
*applying* in-scope changes is the future Write stage (see `LATER.md`) — today it's
still read-only.

When launched **inside a `launchdarkly` folder**, the conductor automatically uses
the read-only `ld-tools` research MCP (Slack/Jira/Confluence/GitHub/people) — no
setup needed.

## On-disk history (in WORK_DIR)
```
<WORK_DIR>/claude-conductor/
  goal-history/<goal-slug>/
    meta.json              { title, createdAt }
    <goal-slug>.md         goal doc (draft plan + suggested subtasks; final summary on close)
    <goal-slug>-plan.md    saved goal plan (Save plan → goal)
    <subtask-slug>.md      subtask brief + findings + saved summary
    plan/<subtask>-plan.md saved subtask plan (Save plan → subtask)
    _context/              any uploaded context files
```

## Run it
`/run-conductor` (slash command) launches it, or:

```bash
cd ~/code/claude-conductor
npm install                          # first time only — also links the slash commands globally
WORK_DIR=$PWD/scratch npm run dev    # server :4000 + web UI
```

Open the URL Vite prints (5173, or 5174 if busy). Point `WORK_DIR` at a real repo
to research that codebase. `/run-conductor [repo]` targets a repo (or the current
one) and reuses an already-running instance; stop the app anytime with
`/stop-conductor`.

## Using it
1. **Home → + New goal** → title (unique) + description. Or **Generate from
   exploration** (title only) or **Upload a file** as context. Each goal also has
   **Open / Close** buttons on the home list. (Or create one from a terminal with
   `/conductor-goal`.)
2. The conductor researches and drafts the goal doc. Chat with it; **Save goal
   plan** writes `<goal>-plan.md`, and **Update the goal plan…** has it revise.
3. The goal page shows the **conductor panel + subtasks**. **+ New subtask** → a
   read-only explorer runs. Per subtask: **message the explorer** (two-way),
   **Save plan** (writes `plan/<subtask>-plan.md`), **Close** (auto-saves a
   summary, then stops). Each running command shows **elapsed + tokens** with a
   **Cancel** ✕.
4. Delete a subtask (✕ **Delete**, no save) or a saved subtask from its list;
   delete a whole goal from the home list (must be closed first).
5. **Close goal** → final summary written, back to home. **Open** any past goal to
   resume from its saved docs.

**Stages.** Every goal has a stage — **Plan → Write → Test → Deploy** — shown as a
badge on the home list and goal bar, with **◀ / ▶** controls to step back/advance one
stage at a time. Any goal can be opened in **Plan** anytime (opening one just switches
the live workspace), but **only one goal may be past Plan** at a time. Advancing
**Plan→Write** snapshots the plan into `write-input/` so the (future) Write stage
works off that frozen copy even if you keep planning. *Write/Test/Deploy execution
isn't built yet — see `LATER.md`.*

In the new-goal modal you can also **Generate from current exploration** (no title):
the conductor explores your project, proposes the whole goal, and seeds itself with a
fork of that exploration so it isn't redone.

## Drive it from a terminal Claude session
If you're already running Claude Code in your repo and have explored it there, you
can hand that exploration straight to the conductor — it **forks your terminal
session**, so the goal/subtask inherits everything you've explored (no re-running).

The slash commands live in this repo under `.claude/commands/`, so they're
available automatically in any Claude session working **inside this repo**. To use
them from **anywhere** (e.g. a session in the repo you're exploring), `npm install`
already linked them into your global `~/.claude/commands/` (via a `postinstall` that
runs `npm run setup`), pointing back at this clone — no hardcoded paths, so it's
identical wherever you cloned to, and `git pull` keeps the commands current. Re-run
`npm run setup` manually only if you move the clone or a new command is added.

(`run-conductor` then finds this clone automatically via that symlink; override with
the `CONDUCTOR_DIR` env var if needed.) Start the conductor with `WORK_DIR` pointing
at the repo you're exploring (so the session fork lines up), then from your terminal
Claude session in that repo:
```
/conductor-goal trace how auth tokens flow     # open a new goal, seeded with this session (description optional)
/conductor-subtask where is the token refresh path?   # add a subtask to the open goal, seeded too (description optional)
```
Both generate a title for you and use the `CLAUDE_CODE_SESSION_ID` env var to
identify your session and POST it to the conductor, which forks it. Watch the result
in the browser tab.

## Terminal commands
Slash commands live in `.claude/commands/` and are symlinked into
`~/.claude/commands/` by `npm install` (or `npm run setup`) for global use:

| Command | What it does |
|---|---|
| `/run-conductor [repo]` | Launch (or reuse) the app — server `:4000` + web UI. Targets `[repo]`, else the current repo; auto-finds the clone (override with `CONDUCTOR_DIR`). |
| `/stop-conductor` | Stop the running app (server + Vite). |
| `/conductor-goal [desc]` | Create + open a goal, **seeded from this terminal session** (forks it). Title auto-generated; `[desc]` optional (else inferred from the session). |
| `/conductor-subtask [desc]` | Add a read-only explorer subtask to the open goal, seeded from this session. Title auto-generated; `[desc]` optional. |
| `/conductor-changes [in-scope]` | Have the conductor write its suggested code changes (in-scope + out-of-scope). `in-scope` → re-plan confined to the scope folder. |
| `/conductor-stage advance\|back [slug]` | Move a goal through **Plan → Write → Test → Deploy** (one step; `slug` defaults to the open goal). |

All but `run`/`stop` require the server running and act on the **open** goal;
`conductor-goal`/`-subtask` pass `$CLAUDE_CODE_SESSION_ID` so the conductor inherits
your exploration. Each wraps an HTTP call (see below), so they're scriptable too.

```bash
cd ~/code/claude-conductor
WORK_DIR=$PWD/scratch npm run dev    # server + web
npm run dev:server / npm run dev:web # split logs (optional)
npx tsc --noEmit                     # typecheck (from web/ or server/)
( cd server && npm test )            # deterministic structure tests

# HTTP (same port as the WS server) — the terminal commands above wrap these
curl localhost:4000/goals                                   # list goals
curl -X POST localhost:4000/goals -H 'content-type: application/json' \
     -d '{"title":"Explore Auth","description":"…","seedSessionId":"<optional>"}'   # create + open
curl -X POST localhost:4000/goals/auto -H 'content-type: application/json' \
     -d '{"seedSessionId":"<optional>","focus":"<optional>"}'  # conductor proposes the goal
curl -X POST localhost:4000/subtasks -H 'content-type: application/json' \
     -d '{"title":"Trace add","description":"…","seedSessionId":"<optional>"}'      # add to open goal
curl -X POST localhost:4000/changes -H 'content-type: application/json' \
     -d '{"inScopeOnly":false}'                                  # write suggested code changes
curl -X POST localhost:4000/stage -H 'content-type: application/json' \
     -d '{"slug":"explore-auth","dir":"advance"}'                # advance/back a goal's stage
curl -X POST "localhost:4000/goals/file?title=Explore%20Auth&name=spec.md" --data-binary @spec.md
```
`seedSessionId` (optional) is a Claude session id the conductor forks so the goal /
explorer inherits its exploration. The slash commands pass `$CLAUDE_CODE_SESSION_ID`.

## Layout
```
.claude/commands/ # slash commands: run-/stop-conductor, conductor-goal/-subtask/-changes
server/src/
  index.ts        # http+ws server; goal + plan lifecycle, single-goal state
  history.ts      # on-disk history under claude-conductor/goal-history
  instructions.ts # overarching read-only conductor instructions (+ scope note)
  scope.ts        # detectRepoRoot — explore the whole repo, scope writes to the launch folder
  conductor.ts    # parent session (writes only in the goal folder)
  child.ts        # read-only explorer (multi-turn: explore + save)
  ldtools.ts      # LaunchDarkly research MCP (read-only, auto under launchdarkly)
  protocol.ts     # shared message types (kept in sync with web/src/protocol.ts)
  test/           # structure.test.ts (npm test) + edge.integration.mjs
web/src/
  App.tsx         # WS state + hash router + theme
  components/      # HomePage, NewGoalModal, GoalPage, ParentPanel,
                   # RunningSubtasks, NewSubtaskModal, SuggestedSubtasks, ActivityBadge,
                   # ConnectionSymbol
```

## More
- **DEMO.md** — a guided ~5-minute walkthrough.
- **LATER.md** — deferred features (terminal orchestration, the write/apply
  phase, etc.) and why.
