# Skills, Modes, and Safe Parallel Writes: Overall Plan

Chosen proposals: A1, B1 (B2 as fallback), C1, D1, E1, F1
(`research/2026-12-10-proposals-skills-modes-locks.md`). Research:
`research/2026-12-10-skills-modes-locks.md`.

This is the master plan. Each step gets its own detailed plan (`plans/6.<n>-<slug>.md`)
written right before that step starts, after research specific to it. Each step is one
stacked branch (`9.<n>-<slug>`), committed and pushed after `npm run check` passes.

## Goal

A developer runs tam's skills by hand or as one automatic chain, switches between the two
at any point in the same session (and inside subtasks), edits the skill set to fit their
own workflow, and never has two agents writing the same code at the same time.

## Requirements (each maps to a test)

1. Bundled skills plan, write, debug, test; list, add, edit, remove, restore skills.
2. Step mode: run any skill by hand, from tam (`tam step`, sidebar) or inside the agent
   (`/tam:<skill>` in Claude; a one-line prompt elsewhere).
3. Automatic mode: one command runs an ordered list; each step's output is the next
   step's input; gates stop the chain on a missing output or a blocked step.
4. Switching: typing during a chain pauses it; resume continues at the next step; works
   in the same session and in subtasks.
5. Flows are editable (order, add, remove skills).
6. Parent pauses writing while a child is writing, resumes once the child's work is in
   its branch; siblings never write the same file at once; contending writes go in
   request order.
7. The four skills are measured against a no-skill baseline on hard and large tasks, and
   improved where they fall short; preferences are captured per skill.
8. Everything else in tam stays coherent (sidebar, brief, history, recap, demo, docs),
   and the whole project passes review and tests at the end.

## Steps

| # | Step | Depends on | Estimate |
|---|---|---|---|
| 0 | Research, proposals, this plan | none | done |
| 1 | Groundwork: CLAUDE.md (module map, rules, checks) and CI (lint, types, tests with tmux) so every later step is checked | none | 0.5 h |
| 1b | Rename to Baton (user decision 2026-12-10): command `baton` with `tam` kept as an alias, product name in UI and docs, plugin namespace `/baton:<skill>`; internal paths and env vars keep working for existing projects | 1 | 1 h |
| 2 | Skills library (A1): bundled folder, user layer, config, `tam skills` commands, per-launch plugin dir, inline prompt for other harnesses | 1 | 2 h |
| 3 | Step mode (B1 part 1): `typeLine` helper with Enter checks, `steps` table, `finish_step` tool, `tam step`, `/tam:` detection in UserPromptSubmit, sidebar step line and key | 2 | 2 h |
| 4 | Automatic mode (B1 part 2): flows config, `flow_runs`, Stop-hook continuation with gates, pause on user prompt, resume, `delegate_task` `flow`, B2 fallback | 3 | 3 h |
| 5 | Safe parallel writes (C1): leases and FIFO queue, PreToolUse deny, parent pause, auto-land queue, refresh waiting child, resume line, Bash-write audit | 1 (independent of 2-4) | 3 h |
| 6 | The four skills (D1) + `preferences.md` + `tam skills note` (F1) | 2 | 1.5 h |
| 7 | Skill evaluation and iteration (E1): eval harness, sample projects (small, hard bugs, tam-sized), A/B runs, revise skills, `tam skills review` (F1) | 4, 6 | 3 h + run time |
| 8 | Cohesion: sidebar, brief, history, recap, README, docs, demo stage with a chain mid-run; Codex Stop/PreToolUse wiring (trust note); Gemini fallback | 4, 5, 6 | 2 h |
| 9 | Whole-project review: find-bugs method over the whole repo, fixes, full tests, real-session smoke test of a chain and two contending children, demo re-record, PR | all | 2 h |

Total: about 19 hours of work plus model run time for step 7.

## How the rest of tam adapts

- Launch: adds `--plugin-dir`; hook settings unchanged in shape (PreToolUse starts
  returning deny decisions; Stop may return a continuation).
- Hooks: stay fail-open (never break the agent) and log errors; the land-time audit is
  the backstop for missed writes.
- Delegation: `delegate_task` gains `flow`; children acquire leases; completed handoffs
  enqueue an auto-land instead of waiting for a manual `tam land` (manual stays for
  conflicts).
- Brief / checkpoints: the brief names the current flow step and the last step outputs;
  finishing a step can save a checkpoint.
- Sidebar: per task, the flow position (`plan ✓ write ● debug · test`), paused state,
  "waiting for #7 (src/x.ts)"; keys to run a step and pause/resume.
- History / recap: steps and landings appear as events.
- Demo: the halfway stage shows a chain mid-run and a child waiting on a file lease.
- Harness priority: Claude gets everything natively; Codex gets steps via one-line
  prompts, Stop continuation and the write gate once its hooks are trusted; Gemini and
  any other harness get one-line prompts and worktree isolation with ordered landing.

## Risks

- Stop continuation is new territory for tam; if it misbehaves, step 4 falls back to
  typing the next step after Stop (same state machine, different trigger).
- File-level leases serialize edits to different parts of one file.
- Real model runs in step 7 cost usage; their count is set with the user.
