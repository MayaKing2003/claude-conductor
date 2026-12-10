---
name: test
description: Verifies a change is finished and working, with fresh evidence: runs the repo's full checks, matches every requirement in the plan to a passing test or a real run of the program, fills gaps with tests that can fail, and reports only what actually ran. Use before calling work done, or when Baton runs the test step.
argument-hint: "[plan path or what to verify] [mode=auto]"
disable-model-invocation: true
---

Decide whether the work is done, using evidence you produce now. Passing tests alone is
not done: the requirements must be met and the program must work when you run it.

Input: $ARGUMENTS
Usually a plan path; may also name a debug report. Without one, use the newest plan for
this task, or the task's instructions.

```
- [ ] 1 Requirements listed       - [ ] 2 Full check run fresh
- [ ] 3 Requirements matched      - [ ] 4 Gaps filled with tests
- [ ] 5 Program run for real      - [ ] 6 Final check run
- [ ] 7 Report written            - [ ] 8 Finished
```

## 1. List what must be true
Take every requirement from the plan (or the task) and every open item from the debug
report, if there is one. Number them.

## 2. Run the full check fresh
Run the repo's complete check (lint, types, tests) now, even if an earlier step did.
Record the exact command, the exit code, and the counts. A failure here is a finding.

## 3. Match each requirement to evidence
For each requirement, name the test that proves it or the command you ran, and mark it
met, partial, or missing. A test proves a requirement only if it would fail when the
requirement broke.

## 4. Fill the gaps
For each partial or missing requirement that a test can cover, write a test that
asserts the specific behavior, one edge case, and one error path. Mock only what can't
run for real (network, clock, paid services). Never weaken or delete an existing test.
If a new test fails, the code is wrong or the requirement isn't met: report it; fix it
only if the fix is small and obvious, and rerun.

## 5. Run the program for real
Exercise the changed behavior the way a user would: run the CLI command, start the
server and call the endpoint, open the page, or drive the TUI. Record the exact commands
and the relevant part of the output. If it can't be run here, say why.

## 6. Run the full check again
After any change, run the complete check once more and record the result.

## 7. Report
Write `.tam/runs/<task id>/test.md` (or `test-report.md` at the repo root outside Baton):
- Verdict: done, or not done with what's missing.
- Check: command, exit code, counts.
- Requirements: number, status, evidence.
- Real run: commands and output excerpts.
- Tests added.
Only include results that actually happened in this run.

## 8. Finish
Print the verdict and the counts. Save a checkpoint if Baton's `save_checkpoint` is
available (verification entries: command and passed/failed). If Baton's `finish_step`
tool is available, call it with `output` set to the report path, a `summary`, and
`outcome` `done` when every requirement is met and checks pass, otherwise `blocked`
with what's missing.
