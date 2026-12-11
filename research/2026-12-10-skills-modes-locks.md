# Research: skills, step/automatic modes, and safe parallel writes

Date: 2026-12-10. Code as of branch `8.13-agent-tools` (3a50170). Installed: Claude Code
2.1.341, codex-cli 0.175.0, gemini 0.73.0.

Request (summary): ship a set of editable skills with tam (plan, write, debug, test);
two modes, step-by-step (the user calls each skill) and automatic (one command runs an
ordered list, each step's output feeding the next); switch modes freely inside one task
and session, including in subtasks; let users add, edit, and remove skills; and make
parent and child agents never write the same code at once (parent pauses writing while
a child writes and resumes once it has the child's code; siblings take turns per section
in request order). Then make the four skills strong, test them on hard and large
projects, and personalize them.

## Summary

tam already has the pieces this needs: per-session hook settings for 8 Claude Code
events, an MCP server per session, worktrees per child, a merge preview and merge
(`tam land`), and a dependency system that starts tasks when others finish. It has no
way to type into a running agent, no notion of skills or steps, and no locks; children's
work only reaches the parent through a manual `tam land`. Evidence favors: a tam-driven
chain over the live session with file-based handoffs and gates between steps; per-file
FIFO leases held until the child's work lands, enforced by a PreToolUse deny; and short,
evidence-first skills measured against a no-skill baseline.

## 1. How tam works today (code)

- Launch: `src/core/launch.ts:136-213`. Each Claude session gets
  `--settings <dir>/settings.json` with a `tam hook <Event>` command for every event in
  `HOOK_EVENTS` (`launch.ts:31-40`, built by `hookSettings()` `launch.ts:89-95`), an MCP
  config, `--allowedTools mcp__tam`, an appended system prompt, and an optional first
  prompt after `--`. Codex and Gemini go through `otherAgentLaunch` (`src/core/agents.ts`):
  Codex gets the MCP server via `-c mcp_servers.tam.*` and the brief as its prompt; Gemini
  gets the brief only. Neither reports status (no hooks wired), so tam marks them
  "working" from the start (`launch.ts:205-207`).
- Hooks: `src/hooks/index.ts`. Status per event (`statusFor`, lines ~134-150): Stop and
  SessionStart -> idle, UserPromptSubmit/PreToolUse/PostToolUse -> working,
  PermissionRequest -> waiting, SessionEnd -> stopped (+ automatic snapshot). Context
  providers add text on SessionStart (brief) and UserPromptSubmit (child handoffs, drift
  nudge). PreToolUse is hooked but never denies anything. Hook output type only covers
  `additionalContext` (`HookOutput`).
- Delegation: `src/core/delegate.ts` creates a child task, worktree
  (`src/core/worktree.ts`, branch `tam/<id>-<slug>` under `.tam/worktrees/`), and agent;
  optional `after` makes it wait for siblings (`src/core/chains.ts`). Max four running
  children (`MAX_LIVE_CHILDREN`, added in 21d4e8e).
- Handoffs: `submit_handoff` (`src/mcp/handoff.ts`) records outcome + branch + commit;
  delivered to the parent on its next prompt (`handoffProvider`). `list_handoffs` lists
  them.
- Landing: `src/core/land.ts:45` `previewLanding` (merge-tree, blockers: running agent,
  conflicts, uncommitted changes in the target checkout, detached HEAD) and
  `land.ts:125` `landTask` (merge, close child). Always user-initiated.
- tmux: `src/core/tmux.ts` has no helper that types text into a pane; the only send-keys
  is the ctrl+q pass-through binding (`src/core/workspace.ts:146`).
- Schema: `src/core/schema.ts`, 20 ordered migrations; new tables append a migration.
- Sidebar: `src/sidebar/model.ts` builds rows (status, next step, unread, ready to land,
  waits); `App.tsx` keymap and modes.
- Cost: each hook runs a fresh node process, about 80 ms (`research/2026-12-09-project-review.md`).

## 2. Harness support (skills, hooks, typing into the TUI)

Claude Code (priority 1)
- `--plugin-dir <path>` loads a plugin for one session; layout `skills/<name>/SKILL.md`,
  optional `.claude-plugin/plugin.json` (only `name` required). Plugin skills are
  namespaced `/plugin:skill`, so `/tam:plan` coexists with the user's personal `/plan`
  (https://code.claude.com/docs/en/plugins-reference, https://code.claude.com/docs/en/skills).
  One open report says plugin skills also register bare names (issue #43695), so always
  type the prefixed form.
- `$ARGUMENTS` / `$0` / named args; `${CLAUDE_SKILL_DIR}`; args are appended if no
  placeholder. `disable-model-invocation: true` still allows typing `/name`.
- Hooks (https://code.claude.com/docs/en/hooks): Stop input has `last_assistant_message`;
  a Stop `{"decision":"block","reason":...}` makes Claude continue (capped at 8 in a row).
  UserPromptSubmit input has `prompt` (so tam can tell its own typed steps from the
  user's). PreToolUse returns `permissionDecision: deny|ask|allow` with a reason Claude
  sees on deny; exit 2 also blocks. Default hook timeout 600 s; on timeout the call
  proceeds unless `onFailure: "block"`.

Codex (priority 2)
- Skills from `.agents/skills` (cwd up to repo root) and `~/.agents/skills`; invoked as
  `$name` or `/skills`; no documented per-session skills dir
  (https://learn.chatgpt.com/docs/build-skills).
- Hooks are stable: PreToolUse (deny shape like Claude's, matches `apply_patch|Edit|Write`),
  UserPromptSubmit, Stop; but non-managed hooks must be trusted once in `/hooks`
  (https://learn.chatgpt.com/docs/hooks).

Gemini (priority 3)
- Google moved individual users from Gemini CLI to Antigravity CLI (`agy`) on 2026-06-18;
  Gemini CLI remains for enterprise and API keys
  (https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/).
- Gemini CLI: skills are model-activated (`activate_skill`), not typed; custom commands
  are `.toml` with `{{args}}`; hooks BeforeTool/AfterAgent with deny
  (https://geminicli.com/docs/cli/skills/, https://geminicli.com/docs/hooks/).

Typing into a running TUI with `tmux send-keys`
- Send text with `send-keys -l`, pause, then Enter separately; verify the input cleared;
  Claude Code ignores Enter for 30-50 s after startup; long text is treated as a paste;
  Codex can swallow Enter inside a paste burst
  (https://getcodeman.com/guides/claude-code-enter-key-ignored-tmux,
  https://github.com/Ark0N/Codeman/issues/627). Keep typed lines short and single-line.

Conclusion: a skill file plus a one-line prompt that points at it ("Use the tam skill at
<path> ...") works with every harness that can read files. Claude additionally gets
native `/tam:<skill>` commands through `--plugin-dir`.

## 3. Coordinating parallel writes

- Nearly every tool isolates agents in worktrees or sandboxes and resolves conflicts at
  merge time: Conductor, Vibe Kanban, Cursor, Sculptor, Copilot coding agent, OpenHands
  (sources in the proposals doc). Claude Code agent teams: "Two teammates editing the
  same file leads to overwrites. Break the work so each teammate owns a different set of
  files" (https://code.claude.com/docs/en/agent-teams).
- Advisory per-file claims: 0% semantic conflicts vs 5-10% for character-level CRDT
  editing, with about 11% of writes unclaimed (AgentRoom, https://arxiv.org/html/2608.23740v1).
  Function-level locks are proposed but unmeasured (https://arxiv.org/html/2608.18092).
- Leases with TTL and renewal (mcp_agent_mail); stale mkdir locks and polling without
  order are known failure modes (https://github.com/dicklesworthstone/mcp_agent_mail).
- Merge queues land in order and update waiting branches onto the new base (GitHub
  merge queue, bors, Mergify). `git merge-tree --write-tree` exit code says clean/conflict.
- Clean merges can still break together (https://arxiv.org/html/2609.25396), so tests run
  after landing.
- Bash writes skip Edit/Write hooks; catch them at landing by comparing changed paths to
  held leases.
- SQLite: use `BEGIN IMMEDIATE` for read-then-write transactions; busy_timeout does not
  help a deferred lock upgrade (https://sqlite.org/forum/info/843e9b7f8f8f3398).

## 4. What makes plan / write / debug / test skills work

- Anthropic skill guidance: keep SKILL.md under 500 lines, add only what Claude lacks,
  checklists for multi-step work, feedback loops, plan-validate-execute with an
  intermediate file, evals with a no-skill baseline first
  (https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices).
  ALL-CAPS rules get over-applied; hard rules belong in hooks
  (https://code.claude.com/docs/en/best-practices).
- Prompt chaining with programmatic gates between steps
  (https://www.anthropic.com/engineering/building-effective-agents).
- obra/superpowers (most adopted collection): root cause before fixes, 3 failed fixes
  means stop and rethink; failing test first; plans with exact paths and a verify command
  per task; no completion claim without fresh evidence (https://github.com/obra/superpowers).
- Evidence: planning helps weaker models a lot and strong models mostly on cost
  (https://arxiv.org/abs/2609.20804); plan influence fades as context grows
  (https://arxiv.org/html/2604.12147v1); reproduction tests raise patch precision from
  60.8% to 91.9% (Otter, https://arxiv.org/html/2502.05368v2); self-debugging helps up to
  12% with tests, 2-3% without (https://arxiv.org/abs/2304.05128); passing tests is not
  mergeable (METR: 38% passed, 0/15 mergeable,
  https://metr.org/blog/2025-08-12-research-update-towards-reconciling-slowdown-with-time-horizons/);
  agents edit tests to pass, hidden or read-only tests nearly stop it
  (ImpossibleBench, https://arxiv.org/abs/2510.20270); curated skills give +4.5 points in
  software engineering on average and hurt 16 of 84 tasks, self-generated skills gave
  nothing (SkillsBench, https://arxiv.org/abs/2602.12670).
- Evaluation: skill-creator's protocol (with-skill vs baseline in the same turn,
  checkable assertions, mean and spread) and hidden-test tasks run 3-5 times per arm.

## 5. How this developer works (from their skills, memories, transcripts)

- Chain: research -> make-proposals (pick best) -> plan (`plans/<n>-<slug>.md`, design
  template, "Files Changed" with line numbers) -> implement -> find-bugs -> fix and rerun
  tests -> review -> commit/push. Each stage is invoked by hand
  (`disable-model-invocation: true` in `~/.claude/skills/*`).
- "debug" means their `find-bugs` skill (report-first, evidence or it's a question, gap
  tests that can fail, seam checks, verification subagent).
- Done = finished, working, tested against the real program and the original goals;
  `npm run check` as the gate; only claim what ran.
- Autonomy once the pattern is set; stop for design forks, destructive or outward actions.
- Plain, short output in the terminal; no AI writing tells.
