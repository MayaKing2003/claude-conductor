# Tandem: agents come and go, the task keeps the thread

Tandem organizes your coding-agent sessions (Claude Code first; Codex and Gemini too)
around **tasks** instead of terminal panes. Every task keeps a record that outlives any one
session: what's done, what was decided, what's next. A tmux sidebar shows every task's live
status, any new agent picks up from the record, and agents can hand subtasks to child
agents in their own git worktrees. It runs on your machine only: no server, no API key,
no global install of hooks.

## Where Tandem fits

```
  you ── terminal (tmux) ──┬── Tandem sidebar: tasks, live status, "needs you"
                           │
                           └── agent panes: Claude Code (or Codex, Gemini)
                                  │   ▲
                 hooks + MCP tools│   │brief, handoffs, next skill step
                                  ▼   │
                           Tandem record (SQLite in .git/)
                                  │
                           git worktrees for subtasks → land into the parent
```

Tandem is an add-on, not a new place to work. You keep your editor, your terminal and your
agent's own login; Tandem never calls a model API. It sits between you and the agents and
automates what kept being re-typed: re-explaining the task to a new session, asking for a
plan, a test pass, a PR, copying a subtask's result back. Your IDE is untouched; open the
same repo in it as usual.

| Agent | What it gets |
|---|---|
| Claude Code | everything: live status and "needs you", brief at start, checkpoints, handoffs, skills and flows, write turns, rollover |
| Codex | the brief and MCP tools (checkpoints, delegation, handoffs); no live status, no automatic flow steps, no write turns, no rollover |
| Gemini | the brief only |

## Setup (from nothing)

You need four things: Node 22 or newer, git, tmux, and Claude Code.

**macOS** (with [Homebrew](https://brew.sh)):

```bash
brew install node git tmux
```

**Linux** (Debian/Ubuntu):

```bash
sudo apt install git tmux build-essential
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash   # then open a new terminal
nvm install 22
```

Check: `node --version` should say v22 or higher. If your package manager's Node is older,
install one from [nodejs.org](https://nodejs.org) or with nvm.

**Claude Code**, then sign in once:

```bash
npm install -g @anthropic-ai/claude-code
claude          # follow the login prompt, then /exit
```

**Tandem**, straight from GitHub:

```bash
npm install -g github:MayaKing2003/tandem
tandem --version
```

Upgrading from a build named `claude-conductor`? Run `npm rm -g claude-conductor` first,
or npm stops with `EEXIST` on the `tam` command.

If `tandem` isn't found, npm's global folder isn't on your PATH: add the folder printed
by `npm prefix -g` followed by `/bin`. If the install fails building `better-sqlite3`,
install a C compiler (`xcode-select --install` on macOS, `build-essential` on Linux) and
try again.

**Try it without touching your own code:**

```bash
tandem demo                                   # sample projects in ~/tandem-demo
cd ~/tandem-demo/2-halfway && tandem           # every state at once; q to leave
```

To work on Tandem itself: `git clone https://github.com/MayaKing2003/tandem`,
then `npm install && npm link` inside it (`npm run check` runs lint, types and tests).

## Basic use

```bash
cd ~/your-project                           # any git repo
tandem plan "Add a dark mode toggle"         # a task, and an agent planning it
tandem                                       # the workspace: sidebar left, agent right
```

In the sidebar: `⏎` opens the selected task's agent, `ctrl+q` comes back, `n` jumps to
whatever needs you (a red **needs you** means an agent is waiting on a permission
prompt), `c` creates a task, `?` lists every key, `q` leaves (agents keep running).
Close an agent whenever you like: `⏎` on its task later starts a new one that continues
from the task's record.

## The main workflow: plan → write → test → deploy

Tandem ships four skills that every agent it starts can run:

| Skill | What it does |
|---|---|
| `plan` | Reads the code and writes a plan to `plans/`: the steps, the files, how to test it, and the questions only you can answer |
| `write` | Implements the plan in small commits, following the repo's style guide; big plans can be split across subtasks |
| `test` | Brings the tests up to date, runs them, checks the logic and the usual error sources, finds root causes, fixes, and reports each issue's status |
| `deploy` | A fixed list of commands: review the diff, commit, rebase, push, open a PR, get CI green, merge only when you say yes, release if asked, verify |

Each skill runs only when you (or a flow) start it, never on its own; the top of each
skill file says exactly what triggers it. In step mode the plan starts with a one to three
sentence summary for you and the write step prints what changed against the plan; in
automatic mode the files are written for the next agent. `test` checks everything the
task changed, or a part you name (`/tandem:test the search ranking`); `deploy` ships the
task's pull request, or a group of connected tasks' PRs (`/tandem:deploy group`), and
prints where each PR stands.

Run them two ways:

- **Step mode**, one at a time: press `s` on a task in the sidebar, run
  `tandem step <task> plan`, or type `/tandem:plan` in the agent. You check each result
  before the next.
- **Automatic mode**, in a row: type `/tandem:flow <request>` in an agent, press `f`, or run
  `tandem flow <task>`. Each step starts
  when the last one reports done, with the earlier steps' outputs passed along. A
  blocked step stops the chain and pings you; typing anything to the agent pauses it, so
  you can switch to step mode at any point (`tandem flow resume <task>` continues).

## What else it does

- **The task remembers.** Agents save checkpoints: your requests (latest last), what's in
  progress, done, decisions, what failed, files, and next steps. Any new session starts
  from that; `tandem history` shows every session and subtask, `tandem recap` writes it up.
- **Sessions roll over before the context fills.** At 75% of Claude's context, the agent
  updates the task's summary and a fresh session continues from it in the same spot.
- **Subtasks in their own worktrees.** An agent can delegate to a child agent; the result
  arrives in the parent's next prompt. Subtasks take turns on the same function of a file,
  the parent pauses its own writing while they work, and finished work lands by itself.
- **Claims get checked.** `tandem verify` re-runs the tests an agent says passed; a false
  claim shows ✗ in the sidebar and in the next agent's brief.
- **Chains, inbox, search.** `tandem new "Docs" --after 5` starts a task when #5 finishes;
  `tandem inbox` lists what's waiting on you; `tandem why src/auth.ts` finds why the code is
  the way it is.

## How Tandem is different

Tandem is deliberately smaller than the multiplexers and desktop apps. It's quick to try
and fits the workflow you already have. It borrows openly:

- **herdr and Claude Squad:** the tmux status sidebar and worktree per agent. Where Tandem
  differs: it stays on top of your tmux rather than replacing it, and reads status from
  Claude's hooks rather than the screen.
- **Backlog.md:** "one task, one context".
- **Gas Town and Beads:** work state that outlives sessions, and handoffs.
- **Superpowers and Sculptor:** bundled workflow skills.

| | herdr / Claude Squad | Claude Code agent view / teams | Tandem |
|---|---|---|---|
| Install | replaces tmux / brew; edits global agent config | built in | `npm install -g`; nothing global, configured per launch |
| Unit of work | pane / session | session / team task | a task, across any number of sessions |
| A new session starts from | scrollback, native resume | `/resume`, auto memory | the task's last checkpoint (requests, decisions, what failed) |
| Context fills up | not handled | `/compact` | rolls over to a fresh session at 75%, from a summary |
| Subtask results | read the other pane | subagent returns in-process | handoff arrives in the parent's next prompt |
| Two agents, one file | partition files yourself | partition files yourself | take turns per function; finished work lands by itself |
| "Tests pass," says the agent | take its word | take its word | `tandem verify` re-runs them |

What Tandem doesn't do, on purpose: a GUI, mobile, several machines, dozens of agents.
Those are herdr's and the desktop apps' strengths; leaving them out keeps setup to one line.

No background server and no API key: state lives in SQLite inside the repo's git
directory, and only Claude Code talks to the model. The earlier web-dashboard prototype
is kept at tag `v0-web-dashboard`. Backlog: https://github.com/users/MayaKing2003/projects/1

## Make it yours

Press `,` in the sidebar (or click ⚙ top right) for the settings panel: switches, every
command, and the files below.

| To change | Edit or run |
|---|---|
| Bug log, history, rollover threshold | the settings panel, or `tandem toggle bugs`, `tandem toggle history`, `tandem toggle rollover --at 60` |
| How a skill works | `tandem skills edit plan` (your copy in `~/.config/tandem/skills/`; `tandem skills restore plan` undoes it) |
| Add your own skill | `tandem skills new review`; run it with `tandem step <task> review` or put it in a flow |
| Which skills run in a row | `"flows"` in `~/.config/tandem/config.json`, e.g. `"quick": ["write", "test"]`; run with `tandem flow <task> quick` |
| How agents write code here | `tandem style init` (creates `.tandem/style.md`; commit it), `tandem style add "<rule>"`, `tandem style learn <task>` |
| How this repo deploys | write the steps in `.tandem/deploy.md`; the deploy skill follows them instead of the GitHub default |
| What every agent reads first | `CLAUDE.md` in your repo |
| Use another coding agent | `tandem open <task> --agent codex` (or `gemini`) |
| Phone pings when an agent needs you | `tandem notify https://ntfy.sh/<your-topic>` |
| Work from GitHub issues | `tandem import gh`, then `tandem recap <task> --post` or `tandem pr <task>` |

Environment switches: `TAM_BELL=0` (no terminal bell), `TAM_MOUSE=0` (no tmux mouse
mode), `TAM_KEYS=0` (no `ctrl+q` binding), `TAM_AGENT_LIMIT` (agents before Tandem
suggests reviewing first, default 5).

## Reference

### Commands

**Everyday**

| Command | |
|---|---|
| `tandem` (or `tandem ui`) | Open the workspace: task sidebar on the left, the selected agent on the right |
| `tandem new <title> [-i text] [-p parent] [-g goal]` | Create a task (`-p` makes it a subtask; `-g` only needed with several goals) |
| `tandem list [--all]` | Open tasks and what their agents are doing (`--all`: closed and archived too) |
| `tandem land <task> [--merge]` | Preview merging a subtask's branch into its parent's checkout; `--merge` merges (no fast-forward) and closes the subtask |
| `tandem chain <task> --after <ids>` | Make a task wait for others and start by itself when they finish (`--clear` to stop); `tandem new --after` does the same at creation |
| `tandem inbox` | What wants you, in order: agents waiting on you, failed checks, news since you last looked |
| `tandem open <task> [--fresh] [--background]` | Prints what happened since you last looked, then brings its agent into view. No agent running? Continues the last conversation, or starts from the saved brief. `--fresh`: new conversation from the brief. `--background`: don't switch the view |
| `tandem plan <description>` | Start new work: creates a task and starts its agent on the plan skill |
| `tandem step <task> <skill> [input]` | Run one skill on the task (step mode): types `/tandem:<skill> input` into its agent when it's idle, or starts the agent with it |
| `tandem flow <task> [name] [-i text]` | Run skills in order (automatic mode, default plan → write → test → deploy); each step starts when the last one reports done. `flow status`, `flow resume`, `flow stop`; `--skills a,b` for a one-off list |
| `tandem show <task>` | One task's details |
| `tandem history <task>` | Timeline of the task and its subtasks: sessions (running and ended), checkpoints, handoffs |
| `tandem verify <task>` | Re-run the last checkpoint's test commands in the task's checkout (`--dry-run` lists them); exits 1 if a claim fails |
| `tandem why <words…>` | Search every task's record for words or a file path; decisions rank first |
| `tandem import gh [--label l] [--search q]` | Create tasks from open GitHub issues, linked so each is imported once |
| `tandem pr <task> [--base b] [--dry-run]` | Push a subtask's branch and open a PR with its recap as the body |
| `tandem recap <task> [--post]` | Markdown summary of the task's record (done, decisions, subtasks, next steps); `--post` comments it on the linked GitHub issue |
| `tandem done <task> [--force]` | Mark it done (history is kept) |

**Tasks and goals, and more**

| Command | |
|---|---|
| `tandem goal new <title>` / `tandem goal list` | Goals group tasks |
| `tandem task archive\|reopen\|delete <id> [--force]` | Lifecycle (refuses while an agent is running unless forced; `delete` erases history) |
| `tandem sessions [--all] [--task <id>]` | Agent sessions: running, or with `--all` ended ones too |
| `tandem skills` / `show` / `new` / `edit` / `rm` / `restore` | The skills agents run: bundled plan, write, test, deploy, and your own in `~/.config/tandem/skills` |
| `tandem steps <task>` | The skill steps run on a task, with each one's result |
| `tandem style` / `init` / `add` / `docs` / `check` / `edit` / `learn` | The repo's style guide (`.tandem/style.md`) that agents follow when writing; see below |
| `tandem unlock <task>` | Release a stuck subtask's claims on files, so others waiting can write |
| `tandem toggle [bugs\|history\|rollover] [--at %]` | Turn a setting on or off (no name: show them all); see below |
| `tandem bugs` / `tandem bugs patterns` | The bug log, and what its bugs have in common |

In the sidebar, `n` walks your inbox: tasks waiting on you (longest wait first), then
checkpoints whose checks failed, then subtasks ready to land, then tasks with news. A cyan • marks a task with news
since you last looked (opened it, or watched its agent); select it and the detail card
lists what happened. The header shows how long the oldest wait has been. A terminal bell rings when another task
starts needing you (tmux flags the window; `TAM_BELL=0` turns it off). Away from the
keyboard? `tandem notify https://ntfy.sh/<your-topic>` pings your phone when an agent
needs you or a subtask hands back (any other URL gets a JSON webhook; `--test`, `--off`). `/` filters,
`c`/`C` create a task or subtask in place, `h` shows history, `?` lists every key. The
⚙ in the header's top-right corner (click it, or press `,`) opens settings: turn the bug
log, history and rollover on or off, browse every command, and see the files you can edit
to customize Tandem. Tandem turns on tmux mouse mode in its own workspace for the click;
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
| `q` or `ctrl+c` | sidebar | leave the workspace (agents keep running; `tandem` comes back) |

`ctrl+q` is a tmux key that only acts inside Tandem workspaces and passes through everywhere
else; if you already bind it, Tandem leaves yours alone (`TAM_KEYS=0` skips it).
`tandem stop <task>` stops an agent from a shell.

Statuses: **needs you** (waiting on a permission prompt) · working · idle · starting ·
no agent · ended.

Demoing Tandem? `tandem demo` builds a sample project at its save points in `~/tandem-demo`
in a few seconds, history and all, so you can show every state without waiting on agents.
The halfway project's live agents are scripted replays; ⏎ on any task without an agent
starts a real one. Run it again to reset. [demo/DEMO.md](demo/DEMO.md) has a script.

Older names still work: `tandem start`, `switch`, `resume`, `task add`, `goal add`,
`session list`.

Every command takes `--json`; errors are `{error: {code, message, hint}}` with exit code 1.

Tools the agent gets over MCP: `get_task_context`, `save_checkpoint`, `delegate_task`,
`submit_handoff`, `list_handoffs`, `search_record` (the same search as `tandem why`),
`finish_step` (a skill reports its result), `start_flow` (`/tandem:flow` starts the cycle
in the agent's own session), and `log_bug` (the test skill saves a bigger
bug to the bug log).

#### Skills, one step at a time

Tandem ships four skills, `plan`, `write`, `test` and `deploy` (plus `research`, and `flow`, which runs the four in a row), and every Claude session it
starts can run them as `/tandem:plan`, `/tandem:write`, and so on. Type one yourself in the
agent, press `s` in the sidebar, or run `tandem step <task> <skill>` from a shell; all three
are recorded, and `tandem steps <task>` (or the task's card) shows what each step produced.
Other agents get the same skill as a plain instruction to read its SKILL.md. Change a
skill with `tandem skills edit <name>`, add your own with `tandem skills new <name>`.
`tandem skills rm <name>` moves a skill of your own to the trash, and turns off a bundled
or edited one (your edits stay). `tandem skills restore <name>` undoes it.

`deploy` is a fixed list of commands for a GitHub repo: review the diff, commit, rebase,
push, open a pull request and get CI green, merge only when you say yes, optionally
release, then verify (and revert with a new PR if it broke). If your team ships another
way, write the steps in `.tandem/deploy.md` and the skill follows those instead.

#### The style guide

`tandem style init` puts a starter guide in `.tandem/style.md` (commit it, so every
contributor's agents read the same one): documentation, naming, files and folders,
signposting, errors, tests, commits, dependencies, what your tools enforce, and a Misc
section for anything else. Guidelines are defaults; an agent that departs from one says
why in its commit. The guide has two documentation modes: `humans` (comment only what the
code can't show) and `agents` (each file and central function states its purpose,
contract, and why, for agents arriving without context; better for shared repos).
Switch with `tandem style docs agents`. `tandem style add "<guideline>"` refuses
duplicates, likely contradictions, and a guide past 60 guidelines, since agents follow
long instruction files less well; `tandem style check` looks for both.
`tandem style learn <task>` has an agent study the codebase (config and CI first, then
recent commits and patterns most files share) and add the conventions it finds. Put your
own starter in `~/.config/tandem/style.md` and new repos start from it.

#### Subtasks and the parent never write over each other

Each subtask works in its own git worktree, and Tandem also orders the writes. A
subtask's edit claims the part of the file it touches (a top-level function, class or
constant, or the import block) until the subtask's work lands, so two subtasks can change
different functions of one file at once and git merges them cleanly. Rewriting a whole
file, or an edit Tandem can't place, claims the whole file. Another subtask that wants a
claimed part is told who has it, waits its turn in the order it asked, and gets it (with
the first one's changes already merged into its branch) when that work lands.
While any subtask holds or waits for a file, the parent can read, plan and talk but not
write; it is told when the work is merged into its checkout. A subtask that hands back
a completed result lands by itself once its turn ends, one landing at a time, in order;
if the merge isn't clean, the subtask's agent is asked to merge, resolve and hand back
again (with no agent running, it waits for `tandem land` and you get pinged). `tandem show`
and the sidebar show who holds which files and who is waiting. This covers Claude's
edit tools; a file changed from the shell is caught at landing (a warning) instead.

#### Skills in a row (automatic mode)

`tandem flow <task>` (or `f` in the sidebar) runs a flow: plan, write, test, deploy by
default, or any list you name in `~/.config/tandem/config.json` (`"flows": {"quick":
["write", "test"]}`). Each skill ends by calling `finish_step` with what it produced;
when the agent ends its turn, Tandem checks the step (reported done, its output file
exists) and continues the same session with the next skill, passing the earlier outputs
along. A step that is blocked, or names a file that isn't there, stops the chain and
pings you. Typing anything to the agent pauses the flow, so you can switch to running
steps by hand at any point; `tandem flow resume <task>` picks up at the next unfinished
step. `delegate_task` takes `flow` too, so a subtask can run its own chain and hand back
when it ends.

#### Settings: bug log, history, rollover

`tandem toggle <setting>` flips one; `tandem toggle` shows all three.

- **bugs** (off by default). The test skill logs each bug that took real work (two or
  more fix attempts, real digging, or handed back unsolved): what went wrong, the root
  cause, the fix, and a one-line lesson. The log lives in `~/.config/tandem/bugs.jsonl`
  and keeps the last 90 days, at most 200 bugs. `tandem bugs patterns` shows what they
  have in common (the kind of bug, the step that should have caught it, repeated
  lessons), and `/tandem:research bugs` turns those patterns into proposed skill changes.
- **history** (on). Every checkpoint is kept and starting a task resumes its last
  conversation. Off, new sessions start fresh from the task's latest summary (fewer
  tokens than reloading a long conversation), saving a checkpoint deletes the task's
  older ones, and agents aren't reminded to checkpoint. Each task always keeps its latest
  summary, so rollover works either way.
- **rollover** (on, at 75%). Tandem's sessions report how much of Claude's context they
  use (through the status line, which still shows your own status line if you have one).
  At 75% of the context window (keep it under about 90%: Claude compacts near the top), the
  agent finishes its turn, updates
  the task's summary (your requests quoted, the latest one winning; what's in progress;
  what's done and how it was checked; what failed; the files involved), and a fresh
  session continues from it in the same spot. A running flow carries on with its next
  step. Instructions that conflict without a clear winner are marked UNRESOLVED, and the
  new session asks you about them first. `--at 60` changes the threshold.

### How it works

```
bin/tam.mjs     CLI entry point (runs TypeScript via tsx, no build step)
src/core/       SQLite schema + operations, git/worktrees, tmux workspace, launching, briefs
src/cli/        `tandem` commands (Commander)
src/hooks/      Claude Code hook handler: session status, brief at start, handoff delivery
src/mcp/        MCP server with the agent-facing tools
src/sidebar/    Ink sidebar
test/           Vitest (temp git repos, a fake agent, a private tmux server)
demo/           demo script, sandbox setup, automated rehearsal + captures
```

`tandem open` runs `claude --session-id … --settings <hooks> --mcp-config <tandem mcp> …` in a
tmux pane, so nothing is installed globally and hooks fire only for managed sessions.
The DB is `<git common dir>/tam/tam.db`, shared by every worktree.

### Development

```bash
npm run check      # Biome lint + tsc + Vitest
npm run coverage   # src/core coverage
```

Coverage of `src/core` at 1.1.1: 85% of statements, 76% of branches, 92% of functions
(358 tests). CI runs the check on Ubuntu (Node 22 and 24) and macOS (Node 24).
`test/reliability.test.ts` checks the two reliability targets: 95% of status changes
reach the sidebar within a second (about 0.6 s worst case, counting a full sidebar
refresh), and every committed checkpoint survives 50 forced kills of the writing process.
