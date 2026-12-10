# Claude Conductor (`tam`): agents come and go, the task keeps the thread

Most agent managers track *sessions*: you get a pane per agent, and when it exits, what it
knew goes with it. tam tracks *tasks*. Every task keeps a record that outlives any one
session, and every new agent picks up from it.

- **The task remembers.** Agents save structured checkpoints (done, decisions,
  verification, blockers, next steps, plus git state). Any new session starts from that
  brief, so you never re-explain. `tam history` shows every session, live or ended, and
  every subtask; `tam recap` turns the whole record into Markdown for a PR or standup.
- **The record keeps up with the code.** When commits pile up past the last checkpoint,
  the agent is nudged to save one; if a session ends with unsaved work, tam snapshots it
  automatically. `tam why src/auth.ts` searches every task's decisions, blockers and
  notes, so months later you can still find out why the code is the way it is.
- **Claims get checked.** `tam verify` re-runs the test commands an agent says it ran
  and records what really happened. If "tests pass" turns out false, the sidebar shows
  ✗ and the next agent's brief says not to trust that checkpoint.
- **Agents delegate, results come back on their own.** An agent can hand a subtask to a
  child agent in its own branch and worktree; the child's result arrives in the parent's
  next prompt, with nothing copied by hand.
- **Chains run themselves.** `tam new "Docs" --after 5` (or `delegate_task` with
  `after`) makes a task wait; when #5 finishes (a completed handoff, or `tam done`), its
  agent starts by itself with #5's result in its brief. A chained subtask branches from
  the finished sibling's commit, so it builds on that work.
- **Finished subtasks land in one step.** `tam land 4` previews merging the subtask's
  branch into its parent (commits, files, conflicts, its result and checks);
  `tam land 4 --merge` merges it and marks it done. The sidebar marks subtasks ⇡ ready
  to land.
- **Switch the agent, keep the thread.** `tam open 4 --agent codex` (or `gemini`) runs
  the task with another coding agent from its saved brief. Codex also gets the tam MCP
  tools. Neither has Claude Code's hooks, so their status shows as working and "needs
  you" isn't detected; when they exit, tam snapshots their commits into the record.
- **Issues in, recaps out.** `tam import gh` turns open GitHub issues into tasks (once
  each). `tam recap 3 --post` comments the recap on the issue, and `tam pr 4` pushes a
  subtask's branch and opens a PR whose body is its recap. It all goes through your
  signed-in `gh`, so tam stores no tokens.
- **Coming back takes one glance.** tam remembers when you last looked at each task;
  `tam open` and the sidebar show what happened since (checkpoints, results from
  subtasks, ended sessions), and `tam inbox` puts everything waiting on you in order.
  With more than 5 agents running (`TAM_AGENT_LIMIT`), `tam open` suggests reviewing first.
- **One glance tells you who needs you.** A tmux sidebar lists every task with its live
  status (working, idle, **needs you** on a permission prompt) and what it will do next.
  Enter brings that agent into view.

## How tam is different

| | Typical agent manager | tam |
|---|---|---|
| Unit of work | a session / pane | a task, across any number of sessions |
| When an agent exits | its context is gone | the next one starts from the last checkpoint |
| Subtasks | you split work and copy results back | the agent delegates; the handoff arrives in its next prompt |
| Looking back | scrollback | `tam history` timeline and `tam recap` summary |
| "Tests pass," says the agent | you take its word | `tam verify` re-runs them and records the result |
| "Why is it like this?" | git blame, then guess | `tam why <file or words>` finds the decision |

No background server and no API key: state lives in SQLite inside the repo's git
directory, and only Claude Code talks to the model. The earlier web-dashboard prototype
is kept at tag `v0-web-dashboard`. Backlog: https://github.com/users/MayaKing2003/projects/1

## Quick start

Requires Node 22+, git, tmux, and Claude Code.

```bash
npm install -g github:MayaKing2003/claude-conductor   # installs the `tam` command
# or, to hack on it: git clone … && cd claude-conductor && npm install && npm link

tam demo                              # optional: three sample projects to try it on

cd ~/your-project                     # any git repo
tam goal new "Ship OAuth login"
tam new "Login page" -i "Build the login form and wire it to /auth/start."
tam                                   # opens the workspace: sidebar + agent panes
                                      # sidebar: ⏎ open · n next needing you · / find · c new · ? all keys
```

See [demo/DEMO.md](demo/DEMO.md) for a guided walkthrough (`demo/setup-demo.sh`
creates a sandbox repo).

## Commands

**Everyday**

| Command | |
|---|---|
| `tam` (or `tam ui`) | Open the workspace: task sidebar on the left, the selected agent on the right |
| `tam new <title> [-i text] [-p parent] [-g goal]` | Create a task (`-p` makes it a subtask; `-g` only needed with several goals) |
| `tam list [--all]` | Open tasks and what their agents are doing (`--all`: closed and archived too) |
| `tam land <task> [--merge]` | Preview merging a subtask's branch into its parent's checkout; `--merge` merges (no fast-forward) and closes the subtask |
| `tam chain <task> --after <ids>` | Make a task wait for others and start by itself when they finish (`--clear` to stop); `tam new --after` does the same at creation |
| `tam inbox` | What wants you, in order: agents waiting on you, failed checks, news since you last looked |
| `tam open <task> [--fresh] [--background]` | Prints what happened since you last looked, then brings its agent into view. No agent running? Continues the last conversation, or starts from the saved brief. `--fresh`: new conversation from the brief. `--background`: don't switch the view |
| `tam show <task>` | One task's details |
| `tam history <task>` | Timeline of the task and its subtasks: sessions (running and ended), checkpoints, handoffs |
| `tam verify <task>` | Re-run the last checkpoint's test commands in the task's checkout (`--dry-run` lists them); exits 1 if a claim fails |
| `tam why <words…>` | Search every task's record for words or a file path; decisions rank first |
| `tam import gh [--label l] [--search q]` | Create tasks from open GitHub issues, linked so each is imported once |
| `tam pr <task> [--base b] [--dry-run]` | Push a subtask's branch and open a PR with its recap as the body |
| `tam recap <task> [--post]` | Markdown summary of the task's record (done, decisions, subtasks, next steps); `--post` comments it on the linked GitHub issue |
| `tam done <task> [--force]` | Mark it done (history is kept) |

**Tasks and goals, and more**

| Command | |
|---|---|
| `tam goal new <title>` / `tam goal list` | Goals group tasks |
| `tam task archive\|reopen\|delete <id> [--force]` | Lifecycle (refuses while an agent is running unless forced; `delete` erases history) |
| `tam sessions [--all] [--task <id>]` | Agent sessions: running, or with `--all` ended ones too |

In the sidebar, `n` walks your inbox: tasks waiting on you (longest wait first), then
checkpoints whose checks failed, then tasks with news. A cyan • marks a task with news
since you last looked (opened it, or watched its agent); select it and the detail card
lists what happened. The header shows how long the oldest wait has been. A terminal bell rings when another task
starts needing you (tmux flags the window; `TAM_BELL=0` turns it off). Away from the
keyboard? `tam notify https://ntfy.sh/<your-topic>` pings your phone when an agent
needs you or a subtask hands back (any other URL gets a JSON webhook; `--test`, `--off`). `/` filters,
`c`/`C` create a task or subtask in place, `h` shows history, `?` lists every key.

Moving around:

| Key | Where | Does |
| --- | --- | --- |
| `⏎` | sidebar | open / continue the task's agent |
| `tab` or `→` | sidebar | jump to the agent pane |
| `ctrl+q` | agent pane | jump back to the sidebar (works even when the agent ignores Esc) |
| `x` | sidebar | stop the task's agent (asks y/n; ⏎ restarts it) |
| `esc` | anywhere | cancel · clear the filter · back |
| `↑↓` `j k` `ctrl+n/p` | sidebar | move; `pgup`/`pgdn` page; `g G` / `home end` first/last |
| `ctrl+u` / `ctrl+w` | text fields | clear / delete a word |
| `q` or `ctrl+c` | sidebar | leave the workspace (agents keep running; `tam` comes back) |

`ctrl+q` is a tmux key that only acts inside tam workspaces and passes through everywhere
else; if you already bind it, tam leaves yours alone (`TAM_KEYS=0` skips it).
`tam stop <task>` stops an agent from a shell.

Statuses: **needs you** (waiting on a permission prompt) · working · idle · starting ·
no agent · ended.

Demoing tam? `tam demo` builds a sample project at three save points in `~/tam-demo`
(`1-just-started`, `2-halfway`, `3-finished`) in a few seconds, history and all, so you can
show every state without waiting on agents. The halfway project's live agents are scripted
replays; ⏎ on any task without an agent starts a real one. Run it again to reset.

Older names still work: `tam start`, `switch`, `resume`, `task add`, `goal add`,
`session list`.

Every command takes `--json`; errors are `{error: {code, message, hint}}` with exit code 1.

Tools the agent gets over MCP: `get_task_context`, `save_checkpoint`, `delegate_task`,
`submit_handoff`, `search_record` (the same search as `tam why`).

## How it works

```
bin/tam.mjs     CLI entry point (runs TypeScript via tsx, no build step)
src/core/       SQLite schema + operations, git/worktrees, tmux workspace, launching, briefs
src/cli/        `tam` commands (Commander)
src/hooks/      Claude Code hook handler: session status, brief at start, handoff delivery
src/mcp/        MCP server with the agent-facing tools
src/sidebar/    Ink sidebar
test/           Vitest (temp git repos, a fake agent, a private tmux server)
demo/           demo script, sandbox setup, automated rehearsal + captures
```

`tam open` runs `claude --session-id … --settings <hooks> --mcp-config <tam> …` in a
tmux pane, so nothing is installed globally and hooks fire only for managed sessions.
The DB is `<git common dir>/tam/tam.db`, shared by every worktree.

## Development

```bash
npm run check      # Biome lint + tsc + Vitest
npm run coverage   # src/core coverage
```
