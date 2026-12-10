# Baton: agents come and go, the task keeps the thread

Most agent managers track *sessions*: you get a pane per agent, and when it exits, what it
knew goes with it. Baton tracks *tasks*. Every task keeps a record that outlives any one
session, and every new agent picks up from it.

- **The task remembers.** Agents save structured checkpoints (done, decisions,
  verification, blockers, next steps, plus git state). Any new session starts from that
  brief, so you never re-explain. `baton history` shows every session, live or ended, and
  every subtask; `baton recap` turns the whole record into Markdown for a PR or standup.
- **The record keeps up with the code.** When commits pile up past the last checkpoint,
  the agent is nudged to save one; if a session ends with unsaved work, Baton snapshots it
  automatically. `baton why src/auth.ts` searches every task's decisions, blockers and
  notes, so months later you can still find out why the code is the way it is.
- **Claims get checked.** `baton verify` re-runs the test commands an agent says it ran
  and records what really happened. If "tests pass" turns out false, the sidebar shows
  ✗ and the next agent's brief says not to trust that checkpoint.
- **Agents delegate, results come back on their own.** An agent can hand a subtask to a
  child agent in its own branch and worktree; the child's result arrives in the parent's
  next prompt, with nothing copied by hand.
- **Chains run themselves.** `baton new "Docs" --after 5` (or `delegate_task` with
  `after`) makes a task wait; when #5 finishes (a completed handoff, or `baton done`), its
  agent starts by itself with #5's result in its brief. A chained subtask branches from
  the finished sibling's commit, so it builds on that work.
- **Finished subtasks land in one step.** `baton land 4` previews merging the subtask's
  branch into its parent (commits, files, conflicts, its result and checks);
  `baton land 4 --merge` merges it and marks it done. The sidebar marks subtasks ⇡ ready
  to land.
- **Switch the agent, keep the thread.** `baton open 4 --agent codex` (or `gemini`) runs
  the task with another coding agent from its saved brief. Codex also gets the baton MCP
  tools. Neither has Claude Code's hooks, so their status shows as working and "needs
  you" isn't detected; when they exit, Baton snapshots their commits into the record.
- **Issues in, recaps out.** `baton import gh` turns open GitHub issues into tasks (once
  each). `baton recap 3 --post` comments the recap on the issue, and `baton pr 4` pushes a
  subtask's branch and opens a PR whose body is its recap. It all goes through your
  signed-in `gh`, so Baton stores no tokens.
- **Coming back takes one glance.** Baton remembers when you last looked at each task;
  `baton open` and the sidebar show what happened since (checkpoints, results from
  subtasks, ended sessions), and `baton inbox` puts everything waiting on you in order.
  With more than 5 agents running (`TAM_AGENT_LIMIT`), `baton open` suggests reviewing first.
- **One glance tells you who needs you.** A tmux sidebar lists every task with its live
  status (working, idle, **needs you** on a permission prompt) and what it will do next.
  Enter brings that agent into view.

## How Baton is different

| | Typical agent manager | Baton |
|---|---|---|
| Unit of work | a session / pane | a task, across any number of sessions |
| When an agent exits | its context is gone | the next one starts from the last checkpoint |
| Subtasks | you split work and copy results back | the agent delegates; the handoff arrives in its next prompt |
| Looking back | scrollback | `baton history` timeline and `baton recap` summary |
| "Tests pass," says the agent | you take its word | `baton verify` re-runs them and records the result |
| "Why is it like this?" | git blame, then guess | `baton why <file or words>` finds the decision |

No background server and no API key: state lives in SQLite inside the repo's git
directory, and only Claude Code talks to the model. The earlier web-dashboard prototype
is kept at tag `v0-web-dashboard`. Backlog: https://github.com/users/MayaKing2003/projects/1

## Quick start

Requires Node 22+, git, tmux, and Claude Code.

```bash
npm install -g github:MayaKing2003/claude-conductor   # installs the `baton` command
# or, to hack on it: git clone … && cd claude-conductor && npm install && npm link

baton demo                              # optional: three sample projects to try it on

cd ~/your-project                     # any git repo
baton goal new "Ship OAuth login"
baton new "Login page" -i "Build the login form and wire it to /auth/start."
baton                                   # opens the workspace: sidebar + agent panes
                                      # sidebar: ⏎ open · n next needing you · / find · c new · ? all keys
```

See [demo/DEMO.md](demo/DEMO.md) for a guided walkthrough (`demo/setup-demo.sh`
creates a sandbox repo).

## Commands

**Everyday**

| Command | |
|---|---|
| `baton` (or `baton ui`) | Open the workspace: task sidebar on the left, the selected agent on the right |
| `baton new <title> [-i text] [-p parent] [-g goal]` | Create a task (`-p` makes it a subtask; `-g` only needed with several goals) |
| `baton list [--all]` | Open tasks and what their agents are doing (`--all`: closed and archived too) |
| `baton land <task> [--merge]` | Preview merging a subtask's branch into its parent's checkout; `--merge` merges (no fast-forward) and closes the subtask |
| `baton chain <task> --after <ids>` | Make a task wait for others and start by itself when they finish (`--clear` to stop); `baton new --after` does the same at creation |
| `baton inbox` | What wants you, in order: agents waiting on you, failed checks, news since you last looked |
| `baton open <task> [--fresh] [--background]` | Prints what happened since you last looked, then brings its agent into view. No agent running? Continues the last conversation, or starts from the saved brief. `--fresh`: new conversation from the brief. `--background`: don't switch the view |
| `baton plan <description>` | Start new work: creates a task and starts its agent on the plan skill |
| `baton step <task> <skill> [input]` | Run one skill on the task (step mode): types `/baton:<skill> input` into its agent when it's idle, or starts the agent with it |
| `baton flow <task> [name] [-i text]` | Run skills in order (automatic mode, default plan → write → test → deploy); each step starts when the last one reports done. `flow status`, `flow resume`, `flow stop`; `--skills a,b` for a one-off list |
| `baton show <task>` | One task's details |
| `baton history <task>` | Timeline of the task and its subtasks: sessions (running and ended), checkpoints, handoffs |
| `baton verify <task>` | Re-run the last checkpoint's test commands in the task's checkout (`--dry-run` lists them); exits 1 if a claim fails |
| `baton why <words…>` | Search every task's record for words or a file path; decisions rank first |
| `baton import gh [--label l] [--search q]` | Create tasks from open GitHub issues, linked so each is imported once |
| `baton pr <task> [--base b] [--dry-run]` | Push a subtask's branch and open a PR with its recap as the body |
| `baton recap <task> [--post]` | Markdown summary of the task's record (done, decisions, subtasks, next steps); `--post` comments it on the linked GitHub issue |
| `baton done <task> [--force]` | Mark it done (history is kept) |

**Tasks and goals, and more**

| Command | |
|---|---|
| `baton goal new <title>` / `baton goal list` | Goals group tasks |
| `baton task archive\|reopen\|delete <id> [--force]` | Lifecycle (refuses while an agent is running unless forced; `delete` erases history) |
| `baton sessions [--all] [--task <id>]` | Agent sessions: running, or with `--all` ended ones too |
| `baton skills` / `show` / `new` / `edit` / `rm` / `restore` | The skills agents run: bundled plan, write, test, deploy, and your own in `~/.config/baton/skills` |
| `baton steps <task>` | The skill steps run on a task, with each one's result |
| `baton style` / `init` / `add` / `docs` / `check` / `edit` / `learn` | The repo's style guide (`.baton/style.md`) that agents follow when writing; see below |
| `baton unlock <task>` | Release a stuck subtask's claims on files, so others waiting can write |
| `baton toggle [bugs\|history\|rollover] [--at %]` | Turn a setting on or off (no name: show them all); see below |
| `baton bugs` / `baton bugs patterns` | The bug log, and what its bugs have in common |

In the sidebar, `n` walks your inbox: tasks waiting on you (longest wait first), then
checkpoints whose checks failed, then tasks with news. A cyan • marks a task with news
since you last looked (opened it, or watched its agent); select it and the detail card
lists what happened. The header shows how long the oldest wait has been. A terminal bell rings when another task
starts needing you (tmux flags the window; `TAM_BELL=0` turns it off). Away from the
keyboard? `baton notify https://ntfy.sh/<your-topic>` pings your phone when an agent
needs you or a subtask hands back (any other URL gets a JSON webhook; `--test`, `--off`). `/` filters,
`c`/`C` create a task or subtask in place, `h` shows history, `?` lists every key. The
⚙ in the header's top-right corner (click it, or press `,`) opens settings: turn the bug
log, history and rollover on or off, browse every command, and see the files you can edit
to customize Baton. Baton turns on tmux mouse mode in its own workspace for the click;
`TAM_MOUSE=0` leaves it off.

Moving around:

| Key | Where | Does |
| --- | --- | --- |
| `⏎` | sidebar | open / continue the task's agent |
| `tab` or `→` | sidebar | jump to the agent pane |
| `ctrl+q` | agent pane | jump back to the sidebar (works even when the agent ignores Esc) |
| `s` | sidebar | run a skill on the task (pick by number) |
| `f` | sidebar | run the default flow on the task (asks y/n), or resume a paused one |
| `x` | sidebar | stop the task's agent (asks y/n; ⏎ restarts it) |
| `esc` | anywhere | cancel · clear the filter · back |
| `↑↓` `j k` `ctrl+n/p` | sidebar | move; `pgup`/`pgdn` page; `g G` / `home end` first/last |
| `ctrl+u` / `ctrl+w` | text fields | clear / delete a word |
| `q` or `ctrl+c` | sidebar | leave the workspace (agents keep running; `baton` comes back) |

`ctrl+q` is a tmux key that only acts inside Baton workspaces and passes through everywhere
else; if you already bind it, Baton leaves yours alone (`TAM_KEYS=0` skips it).
`baton stop <task>` stops an agent from a shell.

Statuses: **needs you** (waiting on a permission prompt) · working · idle · starting ·
no agent · ended.

Demoing Baton? `baton demo` builds a sample project at three save points in `~/baton-demo`
(`1-just-started`, `2-halfway`, `3-finished`) in a few seconds, history and all, so you can
show every state without waiting on agents. The halfway project's live agents are scripted
replays; ⏎ on any task without an agent starts a real one. Run it again to reset.

Older names still work: `baton start`, `switch`, `resume`, `task add`, `goal add`,
`session list`.

Every command takes `--json`; errors are `{error: {code, message, hint}}` with exit code 1.

Tools the agent gets over MCP: `get_task_context`, `save_checkpoint`, `delegate_task`,
`submit_handoff`, `list_handoffs`, `search_record` (the same search as `baton why`),
`finish_step` (a skill reports its result), and `log_bug` (the test skill saves a bigger
bug to the bug log).

### Skills, one step at a time

Baton ships four skills, `plan`, `write`, `test` and `deploy` (plus `research`), and every Claude session it
starts can run them as `/baton:plan`, `/baton:write`, and so on. Type one yourself in the
agent, press `s` in the sidebar, or run `baton step <task> <skill>` from a shell; all three
are recorded, and `baton steps <task>` (or the task's card) shows what each step produced.
Other agents get the same skill as a plain instruction to read its SKILL.md. Change a
skill with `baton skills edit <name>`, add your own with `baton skills new <name>`.
`baton skills rm <name>` moves a skill of your own to the trash, and turns off a bundled
or edited one (your edits stay). `baton skills restore <name>` undoes it.

`deploy` is a fixed list of commands for a GitHub repo: review the diff, commit, rebase,
push, open a pull request and get CI green, merge only when you say yes, optionally
release, then verify (and revert with a new PR if it broke). If your team ships another
way, write the steps in `.baton/deploy.md` and the skill follows those instead.

### The style guide

`baton style init` puts a starter guide in `.baton/style.md` (commit it, so every
contributor's agents read the same one): documentation, naming, files and folders,
signposting, errors, tests, commits, dependencies, what your tools enforce, and a Misc
section for anything else. Guidelines are defaults; an agent that departs from one says
why in its commit. The guide has two documentation modes: `humans` (comment only what the
code can't show) and `agents` (each file and central function states its purpose,
contract, and why, for agents arriving without context; better for shared repos).
Switch with `baton style docs agents`. `baton style add "<guideline>"` refuses
duplicates, likely contradictions, and a guide past 60 guidelines, since agents follow
long instruction files less well; `baton style check` looks for both.
`baton style learn <task>` has an agent study the codebase (config and CI first, then
recent commits and patterns most files share) and add the conventions it finds. Put your
own starter in `~/.config/baton/style.md` and new repos start from it.

### Subtasks and the parent never write over each other

Each subtask works in its own git worktree, and Baton also orders the writes. A
subtask's edit claims the part of the file it touches (a top-level function, class or
constant, or the import block) until the subtask's work lands, so two subtasks can change
different functions of one file at once and git merges them cleanly. Rewriting a whole
file, or an edit Baton can't place, claims the whole file. Another subtask that wants a
claimed part is told who has it, waits its turn in the order it asked, and gets it (with
the first one's changes already merged into its branch) when that work lands.
While any subtask holds or waits for a file, the parent can read, plan and talk but not
write; it is told when the work is merged into its checkout. A subtask that hands back
a completed result lands by itself once its turn ends, one landing at a time, in order;
if the merge isn't clean, the subtask's agent is asked to merge, resolve and hand back
again (with no agent running, it waits for `baton land` and you get pinged). `baton show`
and the sidebar show who holds which files and who is waiting. This covers Claude's
edit tools; a file changed from the shell is caught at landing (a warning) instead.

### Skills in a row (automatic mode)

`baton flow <task>` (or `f` in the sidebar) runs a flow: plan, write, test, deploy by
default, or any list you name in `~/.config/baton/config.json` (`"flows": {"quick":
["write", "test"]}`). Each skill ends by calling `finish_step` with what it produced;
when the agent ends its turn, Baton checks the step (reported done, its output file
exists) and continues the same session with the next skill, passing the earlier outputs
along. A step that is blocked, or names a file that isn't there, stops the chain and
pings you. Typing anything to the agent pauses the flow, so you can switch to running
steps by hand at any point; `baton flow resume <task>` picks up at the next unfinished
step. `delegate_task` takes `flow` too, so a subtask can run its own chain and hand back
when it ends.

### Settings: bug log, history, rollover

`baton toggle <setting>` flips one; `baton toggle` shows all three.

- **bugs** (off by default). The test skill logs each bug that took real work (two or
  more fix attempts, real digging, or handed back unsolved): what went wrong, the root
  cause, the fix, and a one-line lesson. The log lives in `~/.config/baton/bugs.jsonl`
  and keeps the last 90 days, at most 200 bugs. `baton bugs patterns` shows what they
  have in common (the kind of bug, the step that should have caught it, repeated
  lessons), and `/baton:research bugs` turns those patterns into proposed skill changes.
- **history** (on). Every checkpoint is kept and starting a task resumes its last
  conversation. Off, new sessions start fresh from the task's latest summary (fewer
  tokens than reloading a long conversation), saving a checkpoint deletes the task's
  older ones, and agents aren't reminded to checkpoint. Each task always keeps its latest
  summary, so rollover works either way.
- **rollover** (on, at 75%). Baton's sessions report how much of Claude's context they
  use (through the status line, which still shows your own status line if you have one).
  At 75% of the point where Claude would compact, the agent finishes its turn, updates
  the task's summary (your requests quoted, the latest one winning; what's in progress;
  what's done and how it was checked; what failed; the files involved), and a fresh
  session continues from it in the same spot. A running flow carries on with its next
  step. Instructions that conflict without a clear winner are marked UNRESOLVED, and the
  new session asks you about them first. `--at 60` changes the threshold.

## How it works

```
bin/tam.mjs     CLI entry point (runs TypeScript via tsx, no build step)
src/core/       SQLite schema + operations, git/worktrees, tmux workspace, launching, briefs
src/cli/        `baton` commands (Commander)
src/hooks/      Claude Code hook handler: session status, brief at start, handoff delivery
src/mcp/        MCP server with the agent-facing tools
src/sidebar/    Ink sidebar
test/           Vitest (temp git repos, a fake agent, a private tmux server)
demo/           demo script, sandbox setup, automated rehearsal + captures
```

`baton open` runs `claude --session-id … --settings <hooks> --mcp-config <baton mcp> …` in a
tmux pane, so nothing is installed globally and hooks fire only for managed sessions.
The DB is `<git common dir>/tam/tam.db`, shared by every worktree.

## Development

```bash
npm run check      # Biome lint + tsc + Vitest
npm run coverage   # src/core coverage
```
