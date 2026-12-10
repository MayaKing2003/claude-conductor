# Expansion idea: keep going when the context window fills ("relay")

**Goal:** when an agent's context gets near its limit, the work continues in a fresh
context window automatically, without losing the thread and without you re-explaining.

## What exists today (research)

- **Claude Code auto-compacts** when the window fills: it summarizes the conversation
  and keeps going in the same session. The summary is lossy; specs and decisions can
  "quietly get summarised into vagueness", and quality drops well before the limit
  (reports put noticeable degradation past ~100–150k tokens).
- **Hooks around compaction:** `PreCompact` (matchers `manual`/`auto`) runs before it.
  Its stdout becomes instructions for the summary. `SessionStart` with source `compact`
  runs after it, and its output is added to the new context.
- **Measuring fullness:**
  - The status line gets `context_window` (`total_input_tokens`, `context_window_size`,
    `used_percentage`). Since v2.1.336, `used_percentage` is measured against the
    auto-compact window. It can be null early on and after `/compact`.
  - Every assistant message in the transcript JSONL carries `usage` (input + cache-read
    + cache-creation tokens). The last one tells you how full the window is.
- **The "Ralph loop" (fresh context per iteration):** run `claude -p` in a loop, one fresh
  process per step, with all state in files and git. It avoids degradation and premature
  "I'm done" wrap-ups, but loses implicit memory unless the state files are good.
- **Persistent loops** (Anthropic's ralph-wiggum plugin, `/goal`): a Stop hook re-feeds the
  prompt inside the same session, so context carries over and compacts like any long
  session.

**tam's advantage:** it already has what a relay needs. The checkpoint *is* the state
file, the brief is the hand-over message, `tam open --fresh` starts a new conversation
from it, and the sidebar shows which session is live. tam also already re-injects the
brief on `SessionStart` after compaction (`briefProvider`). The gap: the brief is only as
fresh as the last checkpoint, and nothing acts on context fullness.

## Ideas

### A. Checkpoint before compaction (re-anchor; stay in the same session)
- `PreCompact` hook: save an automatic checkpoint (the drift snapshot already does
  this from git), and print summary instructions: "Keep: tam task #N, its goal, the
  decisions and next steps verbatim."
- `SessionStart(compact)`: the brief is re-injected (exists).
- **Cost:** one hook entry + ~30 lines. **Quality:** better than plain compaction, still
  lossy. **Ships in:** an afternoon. Works with no new UI.

### B. Relay to a fresh session at a threshold ★ recommended
1. **Measure.** On `UserPromptSubmit` and `Stop`, read the *tail* (last ~64 KB) of the
   transcript, take the last assistant `usage`, and divide by the model's window. That's
   O(1) per hook, with no full-file parse. Store `context_pct` on the session row, and
   show "ctx 72%" in the sidebar detail.
2. **Warn at ~70%** (configurable), via the existing context-provider mechanism, like the
   drift nudge: "[tam] Context is 70% full. Finish the current step, then call
   `save_checkpoint` with detailed next steps, then call `relay`."
3. **`relay` MCP tool** (or automatically on the next `Stop` after a fresh checkpoint):
   - tam starts a new session for the same task with `--fresh` and kickoff "You're
     continuing after a context relay; the brief is current."
   - If the old pane was in view, swap the new pane in.
   - End the old session (send `/exit`, or kill the pane once it's idle).
   - History shows "session 3 → session 4 (relay at 71%)".
4. **Safety net:** if the agent ignores the warning and auto-compaction fires first, A
   still applies.
- **Cost:** M (2–3 days). Reuses `launchSession`, `startTask(mode: "new")`, `showPane`, the
  provider pattern and the checkpoint/brief. **Quality:** best, because each window
  starts clean, with a brief written deliberately rather than summarized under pressure.
- **Risk:** the hand-over is only as good as the checkpoint. Mitigate by having `relay`
  refuse when the latest checkpoint is older than the last N tool calls ("save first").

### C. Status-line feed (measurement only)
Install a per-launch `statusLine` command through `--settings` (tam already writes a
settings file per launch) that writes `context_window` to the session row. This is more
accurate than estimating from the transcript, but the status line only runs in interactive
mode, and the field's meaning changed recently. Use it as a second data source for B, or
just for showing "ctx %" in the sidebar.

### D. `tam run <task> --loop` (fresh context per step, headless)
A Ralph loop whose memory is tam's record instead of ad-hoc files: each iteration is
`claude -p` with the brief, does one step, and saves a checkpoint. It stops when the
checkpoint has no next steps, after max iterations, at a token/time budget, or when
`tam verify` passes. This suits long mechanical grinds (migrations, test backfills)
that you don't watch.
- **Cost:** M. **Needs:** budget caps (a loop that can't finish bills you until it's
  stopped).

### E. Stay small: delegate before you fill up
At 50% context, the nudge suggests `delegate_task` for self-contained chunks. Children
start with clean windows and only a handoff summary returns. Cheap (a sentence in the
nudge), and it compounds with B.

### F. Agent SDK supervisor
Run agents through the Claude Agent SDK so tam controls compaction and sessions
programmatically. This gives the most control, but it's a rewrite of the launch layer,
gives up the "it's just your normal Claude Code in tmux" property, and is Claude-only. L.

## Recommendation and order

1. **A now** (hours): cheap, immediate improvement, no behavior change for you.
2. **B with transcript-tail measurement** (days): the real feature, and the most
   "tam-like" one, because tasks already outlive sessions and this makes it automatic.
   Add C later for display accuracy.
3. **E** alongside B (one line).
4. **D** later as its own feature (`tam run`) for unattended work.

Efficiency notes:
- Measure only on hooks that already run; no polling.
- Read a fixed-size tail, never the whole transcript.
- Throttle warnings per session, as drift nudges do (`last_nudge_at`).
- The relay itself costs one new launch; the brief is built from rows tam already has.

## Sources
- [Hooks reference (Claude Code docs)](https://code.claude.com/docs/en/hooks)
- [Status line docs](https://code.claude.com/docs/en/statusline)
- [Issue #114063: used_percentage vs autoCompactWindow](https://github.com/anthropics/claude-code/issues/114063)
- [PreCompact hook: save and re-inject task state](https://automater.ai/intel/claude-code-precompact-hook-reinject-context)
- [The Ralph Loop: running a coding agent in a loop](https://futureagi.com/blog/loop-engineering/ralph-loop/)
- [What a Ralph loop actually is (budgets)](https://lukasgrigis.dev/blog/ralph-loop/)
- [The Ralph Loop and /goal](https://ranjankumar.in/ralph-loop-claude-code-goal-autonomous-coding)
- [frankbria/ralph-claude-code](https://github.com/frankbria/ralph-claude-code)
