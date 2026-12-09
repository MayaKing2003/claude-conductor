# Claude Conductor (`tam`): agents come and go, the task keeps the thread

Most agent managers track *sessions*: you get a pane per agent, and when it exits, what it
knew goes with it. tam tracks *tasks*. Every task keeps a record that outlives any one
session, and every new agent picks up from it.

- **The task remembers.** Agents save structured checkpoints (done, decisions,
  verification, blockers, next steps, plus git state). Any new session starts from that
  brief, so you never re-explain. `tam history` shows every session, live or ended, and
  every subtask; `tam recap` turns the whole record into Markdown for a PR or standup.
- **Agents delegate, results come back on their own.** An agent can hand a subtask to a
  child agent in its own branch and worktree; the child's result arrives in the parent's
  next prompt, with nothing copied by hand.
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

No background server and no API key: state lives in SQLite inside the repo's git
directory, and only Claude Code talks to the model. The earlier web-dashboard prototype
is kept at tag `v0-web-dashboard`. Backlog: https://github.com/users/MayaKing2003/projects/1

## Quick start

Requires Node 22+, git, tmux, and Claude Code.

```bash
git clone https://github.com/MayaKing2003/claude-conductor && cd claude-conductor
npm install
npm link                              # puts `tam` on your PATH (new shells and tmux panes too)

cd ~/your-project                     # any git repo
tam goal add "Ship OAuth login"
tam task add "Login page" -i "Build the login form and wire it to /auth/start."
tam ui                                # sidebar + agent panes; Enter on a task starts it
                                      # in the sidebar: h = history, a = show closed tasks too
```

See [demo/DEMO.md](demo/DEMO.md) for a guided walkthrough (`demo/setup-demo.sh`
creates a sandbox repo).

## Commands

| Command | |
|---|---|
| `tam goal add <title>` / `tam goal list` | Goals |
| `tam task add <title> [-i text] [-g goal] [-p parent]` | Create a task (`--goal` optional when there's one goal) |
| `tam list [--all]` | Tasks by goal with live session status |
| `tam task show\|close\|archive\|reopen\|delete <id> [--force]` | Task lifecycle (refuses with a live session unless forced) |
| `tam ui [--no-attach]` | Open the tmux workspace |
| `tam start <task>` | Launch an agent for a task (hidden pane) |
| `tam switch <task> [--start]` | Bring a task's agent into view |
| `tam resume <task> [--new]` | Continue the last conversation, or start fresh from the brief |
| `tam recap <task>` | Markdown summary of the task's record (done, decisions, subtasks, next steps) |
| `tam history <task>` | Timeline of a task and its subtasks: sessions (live and ended), checkpoints, handoffs |
| `tam session list [--all]` | Sessions, live and (with `--all`) ended |

Every command takes `--json`; errors are `{error: {code, message, hint}}` with exit code 1.

Tools the agent gets over MCP: `get_task_context`, `save_checkpoint`, `delegate_task`,
`submit_handoff`.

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

`tam start` runs `claude --session-id … --settings <hooks> --mcp-config <tam> …` in a
tmux pane, so nothing is installed globally and hooks fire only for managed sessions.
The DB is `<git common dir>/tam/tam.db`, shared by every worktree.

## Development

```bash
npm run check      # Biome lint + tsc + Vitest
npm run coverage   # src/core coverage
```
