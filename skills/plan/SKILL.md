---
name: plan
description: Starts a piece of work. Researches the codebase, compares ways to do the task, picks the best one, and writes a concise plan to plans/ without changing code. Use before building a feature, fix, or refactor bigger than a line or two, or when Tandem runs the plan step.
argument-hint: "[what to build or fix] [mode=auto]"
disable-model-invocation: true
---

**Runs when:** the person types `/tandem:plan <request>`, picks `plan` with `s` in Tandem's
sidebar, or runs `tandem plan "<request>"` or `tandem step <task> plan`; or a flow starts its
first step (`mode=auto`). Never on its own.

Turn a request into a plan another agent could build from without asking anything.
Don't change code.

Request: $ARGUMENTS

`mode=auto` means Tandem runs this as one step of a flow: decide instead of asking.
Without it, a person typed this: ask them at real forks.

```
- [ ] 1 Request found      - [ ] 2 Codebase researched   - [ ] 3 Approaches compared
- [ ] 4 Approach chosen    - [ ] 5 Plan written          - [ ] 6 Plan checked
- [ ] 7 Finished
```

## 1. Find the request
Take the first of these that exists:
1. The request above (minus `mode=auto`).
2. What the person asked for in this session's most recent messages.
3. The Tandem task's instructions (`get_task_context`), if they describe work not yet done.

If none exists (a fresh session and no request), reply with exactly:
"What should I plan? Run `/tandem:plan <what you want built or fixed>`." and stop. In
`mode=auto`, call `finish_step` with outcome `blocked` and that reason instead.

Restate the request in one or two sentences. If it is unrelated to the Tandem task this
session is on and that task already has work in progress, say that it deserves its own
task (`tandem plan "<request>"` gives it one, with its own session), and ask whether to
go on here. In `mode=auto`, go on.

## 2. Research the codebase as it is
Describe what exists; don't redesign yet.
- Read every file, issue, or doc the request names, fully.
- Read the repo's rules: CLAUDE.md, AGENTS.md, CONTRIBUTING, README, and
  `.tandem/style.md` (the style guide the write step follows). If a policy forbids AI help
  (for example a graded assignment), stop and say so.
- Find the entry points, the code paths the change touches, the tests that cover them,
  and how the codebase already solves similar problems. Use `git log` on those paths for
  recent direction. Cite findings as `path:line`.
- Find the repo's check command (for example `npm run check`, `pytest`, `go test ./...`)
  and run it once, so you know which failures already exist.
- For broad searches, use a subagent and keep only its conclusions.

## 3. Compare approaches
List the realistic ways to do this (usually two or three). For each, in a few lines:
what changes, effort (files and size), risk (what could break, what's hard to undo), and
fit (how close it is to patterns the code already uses). The most efficient approach is
the one that meets every requirement with the least new code and risk, not the fastest
to type. If only one approach is reasonable, say why in one line and skip the comparison.

## 4. Choose
Pick the approach with the best fit and the least risk for the goal; when two are about
equal, take the one more common in this codebase.
- Typed by a person, and the choice is a real fork (the approaches differ in cost, risk,
  or what they make easy later): show the comparison and your pick, then wait for their
  answer.
- `mode=auto`, or no real fork: decide, and write the reason in the plan.

## 5. Write the plan
Save it as `plans/<next number>-<slug>.md` (create `plans/` if missing; follow existing
plans' numbering and style). The plan is for the agent that builds it (the write step):
exact and complete. Small, obvious changes get a short plan (10-20 lines: what changes,
where, and the command that proves it). Otherwise use [template.md](template.md) and drop
sections that don't apply. Either way:
- Typed by a person (no `mode=auto`): start the file with `Summary:` and one to three
  plain sentences for that person: the goal and the changes you propose, no jargon or
  paths. In `mode=auto`, leave the summary out; the whole file is for agents.
- Then: `Chosen approach: <name> (<one-line reason>)`.
- Requirements, each paired with the test or check that proves it.
- Files to change with line numbers; new files marked new.
- Tasks in build order, each small enough for its own test cycle, naming its files, the
  change, and a verify command with the expected result. Mark tasks that touch separate
  code and could be built in parallel.
- Assumptions and open questions.
Prefer exact names, paths, and signatures to prose. Keep it as short as it can be while
still complete.

## 6. Check the plan
- Every requirement has a task and a test or check.
- Every listed file exists (or is marked new) and the line numbers match the code now.
- Every command exists in this repo.
- The planned tests can fail: they assert specific behavior and mock as little as possible.
Fix whatever fails a check.

## 7. Finish
Typed by a person: print the plan's `Summary:` sentences, then the plan's path and any
open question, and nothing else. In `mode=auto`, print one line: the path and the number
of tasks. If Tandem's `finish_step` tool is available, call it with `output` set
to the plan's path, a one-paragraph `summary`, and `outcome` `done` (or `blocked`, with
the reason).
