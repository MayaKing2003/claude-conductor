---
name: plan
description: Researches the code and writes an implementation plan to plans/ without changing any code. Use before building a feature, fix, or refactor that is more than a line or two, or when Baton runs the plan step.
argument-hint: "[what to build or fix] [mode=auto]"
disable-model-invocation: true
---

Write a plan someone could build from without asking you anything. Don't change code.

Request: $ARGUMENTS
If the request is empty, use the task's instructions (Baton's `get_task_context` tool).
`mode=auto` in the request means Baton is running this as one step of a chain: record
decisions instead of asking. Otherwise a person typed this command: ask them at real forks.

Copy this checklist and tick it off:
```
- [ ] 1 Ask understood    - [ ] 2 Code researched   - [ ] 3 Size chosen
- [ ] 4 Fork decided      - [ ] 5 Plan written      - [ ] 6 Plan checked
- [ ] 7 Finished
```

## 1. Understand the ask
Restate it in one or two sentences. Read every file, issue, or doc it names, fully. Read
the repo's own rules: CLAUDE.md, AGENTS.md, CONTRIBUTING, README. If a policy file forbids
AI help (for example a graded assignment), stop and say so.

## 2. Research the code as it is today
Find the entry points, the code paths the change touches, the tests that cover them, and
the patterns the codebase already uses for similar things. Note the command that checks
the repo (for example `npm run check`, `pytest`, `go test ./...`) and run it once so you
know which failures already exist. Cite what you find as `path:line`. For broad searches,
use a subagent and keep only its conclusions. Describe; don't redesign yet.

## 3. Choose the size
- Light plan: the change is obvious and small (one or two files, no design choice). Write
  10-20 lines: what changes, where (`path:line`), and the command that proves it works.
- Full plan: everything else. Use [template.md](template.md).

## 4. Decide real design forks
A fork is real when two reasonable approaches differ in cost, risk, or what they make
easy later. For each fork, write two short proposals (overview, key changes, trade-offs,
how to validate) tied to what you found in step 2, and pick the one that fits the
existing code best. When approaches are about equal, choose the one more common in this
codebase.
- Typed by a person: present the two options with your recommendation, then stop and
  wait for their choice.
- `mode=auto`: choose, write the reason in the plan, and continue.

## 5. Write the plan
Save it as `plans/<next number>-<slug>.md` (create `plans/` if missing; look at existing
plans for numbering and style). Start with `Chosen proposal: <name> (<reason>)` when step 4
had a fork. The parts that matter most:
- Requirements, each paired with the test or check that will prove it.
- Files changed, with line numbers of the code to change, and new files marked new.
- Tasks in build order. Each task is small enough to have its own test cycle and names
  its files, the change, and a verify command with the expected result.
- Assumptions and open questions, so a later step can see what you guessed.
Leave out template sections that don't apply. Prefer exact names, paths, and signatures
over prose.

## 6. Check the plan before handing it on
- Every requirement has a task and a test or check.
- Every listed file exists (or is marked new) and the line numbers match the code now.
- Every command is one this repo actually has.
- Tests in the plan can fail: they assert specific behavior, mock as little as possible,
  and don't pile on cases that test the same thing.
Fix the plan where any check fails.

## 7. Finish
Print a summary of at most five lines: the plan's path, the chosen approach, the number
of tasks, and any open question. If Baton's `finish_step` tool is available, call it with
`output` set to the plan's path, a one-paragraph `summary`, and `outcome` `done` (or
`blocked`, with the reason, if the plan can't be written).
