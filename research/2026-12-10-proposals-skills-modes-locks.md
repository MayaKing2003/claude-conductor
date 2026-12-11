# Solution Proposals: skills, modes, safe parallel writes (6 areas)

Research source: `research/2026-12-10-skills-modes-locks.md` (§1 code today, §2 harness
support, §3 parallel writes, §4 skill evidence, §5 how the developer works).

---

## A. Where skills live and how a harness gets them

Context: tam installs nothing globally; every launch is configured on the command line
(`src/core/launch.ts:1-10`). Claude Code loads a plugin per session with `--plugin-dir`
and namespaces its skills (`/tam:plan`), which avoids clashing with the user's own
`~/.claude/skills/plan` (§2). Codex and Gemini have no per-session skills folder (§2).

Proposal A1 (recommended): layered skill folders, one merged plugin per launch
- Overview: bundled skills ship in the package (`skills/<name>/SKILL.md`). The user's
  copies live in `~/.config/tam/skills/<name>/` and win over bundled ones. A config file
  (`~/.config/tam/config.json`) lists disabled skills and named flows. At launch tam
  builds `<git dir>/tam/plugin/skills/` as symlinks to the winning folders and passes
  `--plugin-dir` to Claude. Other harnesses get a one-line prompt pointing at the skill
  file ("Use the tam skill `plan`: read <path> and follow it. Input: ...").
- Key changes: `skills/` (new), `src/core/skills.ts` (resolve, list, new, edit, remove,
  restore), `src/cli/skills.ts`, `launch.ts` (plugin dir arg).
- Trade-offs: nothing global, no name clash, edits apply on the next step (symlinks are
  read fresh). The per-session plugin means typing `/tam:plan` works only inside sessions
  tam started, which is where tam's tools exist anyway.
- Validation: unit tests for precedence and disable/restore; a launch test that the
  plugin dir and arg exist; a fake-agent test that the inline prompt names the file.
- Open questions: per-project skills (`.tam/skills/`)? Proposed: later, if asked.

Proposal A2: install into each harness's own folders
- Overview: copy skills into `~/.claude/skills/tam-*` and `~/.agents/skills/tam-*`.
- Trade-offs: works in every session, but writes to global folders, shadows or collides
  with the user's `/plan`, needs an uninstall step, and breaks tam's no-global-install
  rule. Rejected.

## B. Step-by-step and automatic modes

Context: hooks already fire on every Claude event (`src/hooks/index.ts`). Stop input
carries the last reply, and a Stop `decision: block` with a reason makes Claude keep
going (capped at 8 in a row). UserPromptSubmit carries the prompt text, so tam can tell
its own typed steps from the user's. Typing into a TUI with send-keys is fragile (§2).

Proposal B1 (recommended): tam drives a chain over the live session
- Overview: a flow is an ordered list of skills (default `plan, write, debug, test`).
  `tam flow <task> [name]` starts it; each step ends with the agent calling a new MCP
  tool `finish_step(output, summary, outcome)`. On Stop, if the step finished and its
  gate passes (output file exists, outcome `done`), the Stop hook continues Claude with
  the next step and the previous output as input, so tam never has to type mid-run. If
  the user types anything that isn't tam's step, the flow pauses (step-by-step mode);
  `tam flow resume` (or a sidebar key) continues at the next step. `tam step <task> <skill>`
  or typing `/tam:debug` runs one step by hand, recorded the same way. Subtasks take an
  optional `flow` when delegated and run their own chain. tam types into the pane only
  to start or resume, one short line, with Enter sent separately and checked.
- Key changes: migration (`flow_runs`, `steps`), `src/core/flows.ts`, `src/mcp/step.ts`,
  hook changes (Stop continuation, UserPromptSubmit pause, `/tam:` step detection),
  `src/core/tmux.ts` (`typeLine`), CLI `flow` / `step`, sidebar step display and keys,
  `delegate_task` `flow` input.
- Trade-offs: deterministic order with gates (Anthropic's prompt chaining), per-step
  tracking, pause and resume at step boundaries in the same session. The Stop
  continuation cap is 8; a 4-step flow uses at most 4 plus one nudge. Codex Stop hooks
  need one-time trust; Gemini falls back to typing.
- Validation: hook tests feeding fake Stop / UserPromptSubmit events; fake-agent
  integration test running a 3-step flow end to end, pausing on a user prompt, resuming.
- Open questions: none blocking.

Proposal B2: one orchestrator skill (`/tam:auto`)
- Overview: a single skill tells the agent to run each listed skill in order.
- Trade-offs: no infrastructure and works anywhere, but no gates, steps get skipped as
  context grows (§4, plan influence fades), and pause/resume can't land on a step
  boundary. Kept only as the fallback for harnesses without a usable Stop hook.

## C. Parent and children never write the same code at once

Context: children already work in their own worktrees (`src/core/worktree.ts`) and land
through `previewLanding` / `landTask` (`src/core/land.ts:45,125`). Evidence (§3): keep
isolation, add ordering; per-file claims work in practice; a lease must last until the
change lands; enforce with a PreToolUse deny (not a sleeping hook, which lets the write
through on timeout).

Proposal C1 (recommended): per-file FIFO leases until landing, plus auto-landing
- Overview:
  - A child's first Edit/Write/MultiEdit/NotebookEdit of a file queues a lease (SQLite,
    `BEGIN IMMEDIATE`, ordered by request). If another child holds or is ahead in line
    for that file, the hook denies with a reason ("src/x.ts is being changed by #7; you
    are next. Work on other files, or finish what you can and tam will tell you").
  - The parent's writes are denied while any of its children has started writing and
    that child's work is not yet in the parent's branch (`git merge-base --is-ancestor`).
    The parent can still read, plan, and talk.
  - When a child hands off `completed`, tam lands it automatically if the merge preview
    is clean and the parent has no uncommitted changes in the touched files; landings
    run one at a time in request order (a merge queue). On conflict, the parent stays
    paused and `tam land` is the manual path.
  - Landing releases the child's leases. The next child in line gets the parent's new
    code merged into its worktree before its write goes through. A paused parent that is
    idle gets one typed line: "#7 landed; your code is updated; you can write again."
  - Writes made through Bash skip the hook; at landing tam compares the changed paths
    with the leases held and reports unclaimed files.
- Key changes: migration (`leases`, `land_queue`), `src/core/locks.ts`, hook PreToolUse
  deny output, `land.ts` (auto-land, release), `handoff.ts` (enqueue), resume message.
- Trade-offs: matches the user's rule exactly and has empirical support. File-level locks
  serialize edits to different parts of one file; symbol-level locks (tree-sitter) can
  come later. The parent rule is strict by design (any write pauses), configurable later.
- Validation: unit tests for queue order, grant on release, deny reasons, ancestor
  check; real-git tests for auto-land and refreshing a waiting child; fake-agent
  integration with two children contending for one file.
- Open questions: none blocking.

Proposal C2: merge queue only
- Overview: children write freely in worktrees; only landing is ordered.
- Trade-offs: simplest, but two children can rewrite the same file at once and the
  conflict shows up only at landing, which breaks the user's rule. Rejected; its queue
  is part of C1.

## D. The four bundled skills

Proposal D1 (recommended): short evidence-first skills built from the user's own
- plan: from the user's `plan` + design template, with research and a two-option
  proposal folded in only when there is a real design fork. Exact files with line
  numbers, a verify command per task, each requirement mapped to the test that proves
  it, assumptions and open questions. Step mode asks; automatic mode records and goes on.
  Light plan for one-line changes. Output `plans/<n>-<slug>.md`.
- write: follows the plan's tasks in order, failing test first where a test fits, never
  edits an existing test to pass (flags it instead), runs the repo gate, commits per task.
- debug: the user's `find-bugs` method (two phases, evidence or it's a question, seams,
  verification subagent), then fixes confirmed bugs: reproduce with a failing test, root
  cause, fix, rerun; stop after 3 failed fixes and say so. Step mode can stop at the report.
- test: fresh full run of the repo's checks with command, exit code and counts; each plan
  requirement checked against a test or the real program; gaps filled with tests that
  can fail; no claims without evidence.
- Each skill: under ~150 lines, a checklist, a fixed output, ends with `finish_step`, and
  reads a `preferences.md` the user owns (personalization).
- Trade-offs: fits the user's workflow; small enough to iterate on and measure.

Proposal D2: adopt obra/superpowers skills as-is
- Trade-offs: proven popular, but long, heavy on ALL-CAPS rules that Anthropic says get
  over-applied, and a different workflow from the user's. Use as a reference only.

## E. Testing the skills

Proposal E1 (recommended): A/B runs with hidden tests
- 4-6 tasks: a small feature, two hard bugs in a sample project, and two tasks in a copy
  of tam itself (about 7,600 lines) with seeded bugs. Hidden tests the agent can't see.
- Arms: tam flow with skills vs the same prompt without skills; 3 runs each, headless
  (`claude -p --plugin-dir`). Metrics: hidden-test pass rate, tests edited, false "done"
  claims, time and tokens. Keep changes that beat the run-to-run spread.
- Trade-offs: real model runs cost usage and time (about 30-40 runs).

Proposal E2: qualitative review only (skill-creator style)
- Cheaper, but can't show the skills help, and SkillsBench found skills hurt some tasks.

## F. Personalizing and improving over time

Proposal F1 (recommended): `preferences.md` per skill plus friction signals
- `tam skills note <skill> "<preference>"` appends to that skill's preferences file.
  tam records where the user paused a flow or redid a step; `tam skills review` lists them
  so the skill text can be improved where it actually fails.
- Trade-offs: small, transparent, user-controlled. Self-written skills showed no benefit
  in SkillsBench, so edits stay under the user's review.
