# Testing tam with the real programs

The automated tests use stand-ins (a fake agent, a fake `gh`, a local HTTP server).
This is the checklist for the real thing.

## Already verified by Claude (2026-12-09)

| What | How | Result |
|---|---|---|
| Claude Code flags tam passes (`--session-id`, `--settings`, `--mcp-config`, `--allowedTools`, `--append-system-prompt`, `-n`, `--resume`) | `claude --help`, v2.1.340 | all present |
| Hooks + MCP end to end | one headless `claude -p` run in a scratch repo with tam's real hook settings and MCP config | every hook fired (SessionStart → UserPromptSubmit → Pre/PostToolUse → Stop → SessionEnd); Claude called `get_task_context` and `save_checkpoint`; `tam history` and `tam why` showed the result |
| `tam import gh` against GitHub | read-only import of 3 issues from this repo into a scratch database | created 3 tasks; re-import skipped them |
| tmux | `tmux -V` | 3.8 |

Not verified: anything interactive, Codex and Gemini CLI (not installed here; the
sandbox blocked downloading them), ntfy, and the commands that write to GitHub
(`tam pr`, `tam recap --post`).

## 0. One-time setup (5 min)

```sh
cd ~/code/school/fall26/claude-conductor
git checkout 8.8-tracker-bridge     # has every feature
npm install
npm link                            # puts `tam` on your PATH
claude auth login                   # your sign-in expires Dec 14–17; renew it first
```

Make a throwaway repo so nothing touches real work:

```sh
mkdir -p ~/tam-sandbox && cd ~/tam-sandbox && git init -b main
echo "# sandbox" > README.md && git add . && git commit -m init
tam goal new "Sandbox"
tam new "Write a fizzbuzz.js with tests" -i "Use node:test. Commit when tests pass."
```

## 1. Claude Code, interactive (15 min) — the most important one

Run `tam`, select the task, press Enter. Accept Claude's folder-trust prompt if asked.

| Do this | You should see |
|---|---|
| Watch the sidebar while it works | `● working`, then `○ idle` when it stops |
| Ask it to run a shell command that needs permission | `! needs you`, a terminal bell, and the header counting the wait |
| Ask it to "save a checkpoint" | the next-step line under the task; `tam show 1` |
| Kill the agent's pane (`exit` in Claude), press Enter again | it continues the same conversation (`tam history 1` shows 2 sessions) |
| Ask it to make 3 small commits, then send any message | a `[tam] … save_checkpoint` nudge in its context |
| Ask it to delegate "add a README section" as a subtask | a child task with `tam/2-…` branch; the result arrives in the parent's next prompt |
| `tam land 2`, then `tam land 2 --merge` | preview, then a merge commit `Land #2: …` |
| `tam verify 1` | its recorded test commands re-run; ✓ or ✗ in the sidebar |
| `tam why fizzbuzz`, `tam inbox`, `tam recap 1` | search hits, the attention list, a Markdown summary |
| `tam new "Docs" --after 1`, then `tam done 1` | "Started waiting task #3" |

If something looks wrong, run `cat .git/tam/hooks.log` and send me the output along with what you did.

## 2. Codex CLI (10 min)

```sh
npm install -g @openai/codex && codex login
cd ~/tam-sandbox && tam new "Add a --help flag to fizzbuzz.js" --agent codex
tam                                  # select it, Enter
```

Check: Codex starts with the task brief as its first message, and `/mcp` inside Codex
lists a `tam` server. **If Codex rejects the `-c mcp_servers.tam…` arguments**, copy the
error to me; that's the part I couldn't verify. Expected limitation: the sidebar shows it as
"working" the whole time (Codex has no hooks for tam).

## 3. Gemini CLI (10 min)

```sh
npm install -g @google/gemini-cli && gemini      # sign in once, then quit
tam open 1 --agent gemini                         # after the Claude session has ended
```

Check: Gemini opens interactively with the brief. When you quit it, `tam history 1`
should show an automatic checkpoint listing its commits. (It gets no tam tools.)

## 4. Phone pings (5 min)

1. Install the ntfy app, subscribe to a hard-to-guess topic, e.g. `tam-<random words>`.
   ntfy topics are public: anyone who knows the name can read them, and pings include
   task titles.
2. `tam notify https://ntfy.sh/<topic> --test` → a phone notification.
3. Make an agent ask for permission → "needs you" ping. `tam notify --off` when done.

## 5. GitHub bridge (10 min, writes to GitHub)

Use a private throwaway repo, not this project:

```sh
cd ~/tam-sandbox && gh repo create tam-sandbox --private --source . --push
gh issue create --title "Add a license" --body "MIT is fine"
tam import gh                      # → a task linked to the issue
tam recap <id> --post              # → a comment on the issue
```

For `tam pr`: open the imported task, have the agent delegate the work as a subtask,
then `tam pr <subtask id> --dry-run`, then `tam pr <subtask id>` → a PR whose body is
the recap. Delete the repo afterwards with `gh repo delete tam-sandbox`.

## What to send back

For each section: ✅, or what you did, what you saw, and the last lines of
`.git/tam/hooks.log`. Screenshots of the sidebar help with layout or color issues.
