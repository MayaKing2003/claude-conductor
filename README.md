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

## How it works (terminal-driven)
**Your Claude Code session is the conductor.** The slash commands tell it to
explore / think / plan and post results to the server (`http://localhost:4000`), which
is a shared **coordination + state store** (open goal, stage, git branch, subtask
inbox) — it does not run the planning itself. Commands live in `.claude/commands/` and
`npm install` symlinks them into your global `~/.claude/commands/` (via `postinstall` →
`npm run setup`), so they work from any folder; `git pull` keeps them current.
(`run-conductor` finds this clone automatically; override with `CONDUCTOR_DIR`.)

Typical flow:
```
cd <your project>           # on the git branch you want this goal on
claude                      # open Claude Code — THIS session is the conductor
/run-conductor              # start the server (state store) for this folder
/conductor-goal add OAuth login    # this session explores + writes & prints the plan
#   …refine by talking to Claude Code normally (it edits the goal doc)…
#   in ANOTHER terminal, same folder:
/conductor-subtask          # take the first suggested subtask and plan it
/conductor-subtask-save     # send it back → main: /conductor-integrate folds it in
```

## Terminal commands
| Command | What it does |
|---|---|
| `/run-conductor [repo]` | Start (or reuse) the server. Targets `[repo]`, else the current folder. |
| `/stop-conductor` | Stop the server. |
| `/conductor-goal <desc>` | Create + open a goal; **this session** explores/plans and writes the goal doc (`## Summary` / `## Step-by-step plan` / `## Suggested subtasks`). Records the current git branch. |
| `/conductor-goals` | List goals — stage, git branch, and which is open. |
| `/conductor-open <slug\|title>` | Switch the open goal: saves the current plan first, then checks out the goal's git branch (only if the tree is clean). |
| `/conductor-stage advance\|back` | Move the open goal one step through **Plan → Write → Test → Deploy** (one goal past Plan at a time). |
| `/conductor-integrate` | Main session: fold saved subtask plans into the open goal's plan. |
| `/conductor-subtasks` | List every subtask still open in a terminal and the goal each is attached to. |
| `/conductor-subtask [desc]` | In another terminal (same folder): plan a subtask. No `[desc]` → takes the first suggested subtask. This terminal **owns** it. |
| `/conductor-subtask-save` | Save this terminal's subtask + queue it for the main session to integrate (keep working). |
| `/conductor-subtask-close` | Save + close this terminal's subtask (finish it). |
| `/conductor-sync` | Refresh this subtask terminal with the parent goal's latest plan (subtasks fork a snapshot). |

> The **web UI is shelved** for now — this terminal flow is the supported path. Each
> command wraps a `/conductor/*` HTTP endpoint, so it's scriptable too. (Only the Plan
> stage is active; Write/Test/Deploy are stage labels — execution is deferred, see
> `LATER.md`. The older `/conductor-changes` command targets the shelved web model.)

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
