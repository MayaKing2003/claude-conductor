# tam alpha demo (≈4 minutes)

What it shows: tasks that outlive sessions (and remember them: history + recap), live "needs you" status, resuming from a
saved checkpoint, and an agent delegating to a child agent whose result arrives in the
parent's next prompt, with nothing copied by hand.

## Setup (before recording)

```bash
npm install && npm link                # once, in claude-conductor: puts `tam` on PATH
demo/setup-demo.sh ~/tam-demo          # sandbox repo: calc.mjs + goal + 2 tasks
cd ~/tam-demo
export TAM_AGENT_CMD="claude --permission-mode default"   # so permission prompts appear
tam
```

Use `npm link`, not a shell alias: the shells inside the workspace's panes are new
shells, so an alias defined outside tmux isn't there when you run `tam open` (step 6).

Use a wide terminal (≥140 columns). The first time Claude opens the sandbox it asks
whether to trust the folder: answer yes before you start recording, or cut it out.

## Script

| # | Do | Point out |
|---|----|-----------|
| 1 | `tam` | Sidebar on the left: goal "Calculator v1", two tasks, **no agent**. Home shell on the right. |
| 2 | In the sidebar, Enter on **#1 Add multiply and divide** | tam launches Claude for the task in the right pane, with hooks + MCP configured just for this launch. Badge: **starting → idle**. |
| 3 | Type: *Implement this task now: edit calc.mjs, check it with a quick node one-liner, then commit.* | **● working**, then **! needs you** with a red "!1 needs you" header the moment Claude asks to edit (PermissionRequest hook, ~100 ms). Approve the prompts. |
| 4 | Type: *Save a tam checkpoint of this task. The next step is a proper test file for mul and div.* | Claude calls `save_checkpoint` (completed / decisions / verification / next steps, plus git state). |
| 5 | Kill the pane (`prefix x`, or close it) | Sidebar: **· no agent** within ~2 s. The home shell comes back on the right. The task is still there. |
| 6 | In the home shell: `tam open 1 --fresh` | A **new** conversation opens. Ask: *Without calling tools: what's done and what's next?* It restates the checkpoint, injected at SessionStart. |
| 7 | Type: *Use delegate_task to have a child agent add calc.test.mjs (node:assert) covering mul and div, including division by zero. It should run the tests, commit, and submit_handoff. Don't wait for it.* | Sidebar: child **#3** nested under #1, **● working**, in its own branch + worktree (`.tam/worktrees/3-…`). Optional: select #3 and Enter to watch it, then Enter on #1 to come back. |
| 8 | When #3 goes **○ idle**, type in #1: *Any update on the subtask?* | The child's handoff (outcome, branch @ commit, summary) arrives with this prompt. The parent reports it and asks before merging. |
| 9 | `tam list` | Tasks and status from the CLI (`--json` for scripts). |
| 10 | `tam history 1`, then `tam recap 1` | Every session (the killed one too), the checkpoint and the child's handoff in one timeline; then the same record as a paste-ready Markdown summary. In the sidebar, `h` shows the same history. |

## Functional vs. not yet

Working in the alpha:
- Goals and tasks (CLI), task lifecycle (close / archive / reopen / delete with guards)
- Per-launch Claude Code sessions in tmux; sidebar with live status (working, needs
  you, idle, starting, no agent); switching panes; dead-pane detection
- Structured checkpoints with git metadata; task brief injected at session start;
  `tam open` (continue the last conversation, or `--fresh` from the brief)
- `delegate_task` → child task + worktree + agent; `submit_handoff`; delivery on the
  parent's next prompt
- Drift nudges (save a checkpoint after 3+ unsaved commits) and an automatic snapshot
  when a session ends with unsaved work; `tam why` search over every task's record
- `tam verify`: re-runs a checkpoint's recorded test commands; contradicted claims
  show in the sidebar and the next brief
- "Since you last looked": news markers in the sidebar, a catch-up in `tam open`, and
  `tam inbox`
- Task chains: `tam new --after`, `tam chain`, `delegate_task` `after`; the waiting task
  starts when its dependencies finish
- `tam land`: preview and merge a finished subtask's branch

Placeholders / not yet built:
- `tam done` doesn't yet require a recent checkpoint
- No `/checkpoint` slash command; ask the agent in words
- Delegation: no 4-child limit, no clean-worktree enforcement, no conversation fork,
  no worktree cleanup command
- Codex and Gemini CLI adapters (`--agent`) are untested against the real CLIs; no live
  status for them; Gemini gets no tam MCP tools

## Rehearsal

`demo/rehearse.sh <new-dir>` runs this whole script against real Claude Code on a
private tmux server and saves a text capture after each step to `demo/captures/`.
