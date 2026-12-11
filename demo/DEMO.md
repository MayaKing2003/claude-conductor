# Tandem demo (about 6 minutes)

What it shows: tasks that outlive sessions, live "needs you" status, skills run one at a
time (step mode) or in a row (automatic mode), subtasks in their own worktrees that take
turns on the same function, a session that rolls over before its context fills, and the
settings panel.

## Setup (before recording)

```bash
npm install && npm link        # once, in your tandem clone: puts `tandem` on PATH
tandem demo                     # builds ~/tandem-demo/1-just-started … 4-all-skills
```

Use `npm link`, not a shell alias: the shells inside the workspace's panes are new
shells, so an alias defined outside tmux isn't there.

Use a wide terminal (at least 140 columns). `tandem demo` can be re-run any time; it resets
every project to its save point (`tandem demo --stage 2` resets one).

The four projects (a small recipe CLI, "recipe-box"):

| Project | What's in it |
|---|---|
| `1-just-started` | A goal and four tasks, no agents yet. ⏎ on a task starts a real Claude. |
| `2-halfway` | Every state at once: an agent that needs you, agents working, a subtask ready to land, failed checks, a task waiting in a chain, a flow partway through, two subtasks taking turns on one function, a session close to rolling over, and one that already did. The agents here are scripted stand-ins, so nothing costs anything. |
| `3-finished` | Everything landed and verified: history, recap and `tandem why` have a full record to show. |
| `4-all-skills` | The finished project plus one task (#8) taken through plan → write → test → deploy as a flow: the plan file, the code, the tests, its own deploy steps (`.tandem/deploy.md`), the merge, the v1.1.0 tag pushed to a local origin, and every step in its history. Scripted, like the others. |

## Script

| # | Where | Do | Point out |
|---|---|---|---|
| 1 | `2-halfway` | `cd ~/tandem-demo/2-halfway && tandem` | Sidebar on the left. Red header: **!1 needs you**. Each task's badge is live: needs you, working, ready to land, ✗ checks fail, ⧗ after #3 (a chain), ⧗ waiting. |
| 2 | | Look at the selected task, **#2** | It needs you. The card shows its last checkpoint and **context 71% · rolls over at 75%**. ⏎ shows its agent at the permission prompt; `ctrl+q` comes back. (`n` walks to the next thing that wants you: #5's failed checks, then #7 ready to land, then news.) |
| 3 | | Select **#8 Import recipes from a URL** | Automatic mode: **» plan ✓ write ● test · deploy ·**. Each step starts when the last reports done; the plan step's output (`plans/import.md`) is passed on. |
| 4 | | Select **#10 Rank results** | **⧗ waiting for searchRecipes in src/search.js (#9)**. Two subtasks of #3 want the same function; #9 is changing it, #10 waits its turn and is woken, with #9's change merged in, when #9 lands. Other functions in the file stay free. |
| 5 | | Select **#3**, press `h`; then `esc`, `tab` to the home shell and `tandem show 3` | History: **session 1 rolled over** (its context was nearly full). `tandem show` prints the summary it left: it keeps the person's requests in order ("match whole words (replaces earlier: match any substring)"), what was tried and failed, and the files. A fresh session continued from it. |
| 6 | | Select **#5**, look at the card | **✗ checks fail**: the agent's checkpoint said tests pass; Tandem re-ran them and they don't. The test skill's step ended blocked with the reason. |
| 7 | | Press `,` (or click ⚙ top right) | Settings: bug log, history, rollover (←→ moves the threshold). `tab` → every command and what it does; `tab` → the files you can edit to customize Tandem (your skills, style guide, this repo's deploy steps). `esc` closes. |
| 8 | `4-all-skills` | `q`, then `cd ../4-all-skills && tandem`; press `a` (done tasks show), `/import`, `esc`, then `h` | One task through the whole flow: **plan** (→ `plans/import.md`), **write** ("built as planned; one change: …"), **test** (fixed 1 of 1, 13 tests pass), **deploy** (merged, tagged v1.1.0, pushed). Then `cat .tandem/deploy.md`: this repo replaced the default GitHub steps with its own. |
| 9 | `1-just-started` | `q`, `cd ../1-just-started && tandem`; select #2, press `s`, pick **plan** | Step mode: Tandem starts a real Claude and types `/tandem:plan`. (Costs a real session; skip if recording offline.) |
| 10 | `3-finished` | `tandem recap 3`, then `tandem why src/search.js` | The same record as a paste-ready summary; search across every task's decisions. |

Talking points between steps:
- Nothing is installed globally: every agent launch gets its hooks, MCP tools and skills on
  the command line, so your own Claude setup is untouched.
- Subtasks work in their own git worktrees. A parent pauses its own writing while a subtask
  changes code, and continues from the merged result.
- The skills (plan, write, test, deploy) are plain files you can edit: `tandem skills edit plan`.

## Recording

Steps 1–7 are recorded already: `demo/media/halfway.mp4` and `halfway.gif` (about 40
seconds) and screenshots `demo/media/01-…png` to `11-…png`. To re-record after a UI change:

```bash
brew install vhs               # once
vhs demo/tapes/halfway.tape    # from the repo root; about 3 minutes
```

The tape builds a fresh demo in a temp folder, runs on its own tmux server with a plain
prompt (no username or hostname on screen), and uses the scripted stand-in agents, so it
makes no model calls. Step 9 (a skill starting in a real Claude session) needs a real run; record it by hand.

## Clips for a narrated video

Short silent clips in `demo/media/clips/`, one per idea, for cutting together under a
voiceover. Each starts from a freshly built demo, so they can go in any order.

| Clip | Length | Shows | Pairs with |
|---|---|---|---|
| `01-overview.mp4` | 16s | The halfway sidebar, cursor walking every task: each in a different state | Intro, feature list, market position |
| `02-needs-you.mp4` | 23s | #2 needs you → ⏎ shows the agent's permission prompt → `ctrl+q` back → `n` jumps to the next thing → `tandem inbox` | Live status; vs herdr/Claude Squad reading the screen |
| `03-skills-flow.mp4` | 23s | #8's flow card (» plan ✓ write ● test · deploy ·) → `tandem skills` → the plan skill's file | Skills and the two modes; vs Superpowers/Spec Kit |
| `04-subtasks-land.mp4` | 32s | #3's subtasks: #7 ready to land, #9 working, #10 waiting its turn on `searchRecipes` → `tandem land 7` preview → `--merge` → `tandem list` | Delegation, worktrees, per-function turns, auto-merge; vs agent teams / Claude's agent view |
| `05-rollover.mp4` | 21s | #3's history (session 1 rolled over) → `tandem show 3` (requests in order, tried, files) | Rollover and summaries; vs /compact and /resume |
| `06-verify.mp4` | 17s | #5 card ✗ checks fail → `tandem verify 5` re-runs the tests: "checkpoint said passed" | Claims get checked |
| `07-settings.mp4` | 21s | ⚙ settings: switches, rollover threshold, every command, files to customize | Making it yours; light onboarding |
| `08-record.mp4` | 22s | A finished project: `tandem history 3`, `tandem recap 3`, `tandem why src/search.js` | Tasks that outlive sessions; conclusion |
| `10-all-skills.mp4` | 30s | #8's history: plan → write → test → deploy, each step's summary; the plan file; `.tandem/deploy.md`; the merge, the v1.1.0 tag, 13 tests passing | The four-skill workflow; deploy customized per repo |
| `09-setup.mp4` | 18s | `tandem --version`, `tandem demo` building the sample projects, `tandem --help` | Setup in one line; nothing installed globally |

Re-record everything (the tour and every clip): `sh demo/tapes/record-all.sh`.

Not recordable with the stand-in agents (needs a real Claude, and you at the keyboard to
approve its prompts): a skill actually running (plan writing its file, write committing,
test fixing, deploy opening a PR), and a real rollover happening live.

## Rehearsal

`demo/rehearse.sh <new-dir>` drives the older single-project walkthrough against real
Claude Code on a private tmux server and saves a text capture after each step to
`demo/captures/`. It uses real model calls and answers the agent's permission prompts
itself, so run it only in the sandbox folder it creates.
