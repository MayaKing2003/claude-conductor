---
name: write
description: Builds the change described in a plan file, task by task, with a failing test first where one fits and the repo's checks passing at the end. Use after a plan exists, or when Baton runs the write step.
argument-hint: "[plan path] [mode=auto]"
disable-model-invocation: true
---

Build what the plan says, in order, and leave the repo passing its own checks.

Input: $ARGUMENTS
The input names a plan file (usually `plans/<n>-<slug>.md`). Without one, use the newest
plan for this task, or the task's instructions if there is no plan; say which you used.
`mode=auto` means Baton runs this as a chain step: don't stop to ask between tasks.

```
- [ ] 1 Plan read and repo state known   - [ ] 2 Tasks built in order
- [ ] 3 Full check run fresh             - [ ] 4 Checkpoint saved
- [ ] 5 Finished
```

## 1. Before writing
- Read the plan fully, and the repo's rules (CLAUDE.md, AGENTS.md, CONTRIBUTING).
- `git status`: files already modified that the plan doesn't mention aren't yours; leave
  them alone. Work on the task's branch; if you are on the default branch, create one
  named `<task id or short slug>`.
- Know the repo's check command (from the plan or the repo) and whether it passed before.

## 2. Build each task in order
For each task:
1. If it adds or changes behavior a test can see, write that test first and run it. It
   must fail, and for the expected reason (the behavior is missing), not a typo or import
   error.
2. Make the smallest change that makes it pass. Follow the patterns the code already uses;
   when two ways are about equal, use the more common one here. Comment only what isn't
   obvious from the code.
3. Run the task's verify command, then the repo's check command.
4. Commit with a message that says what changed.

Rules while building:
- Never edit an existing test to make it pass. A test that looks wrong stays as it is and
  goes under "Questions" in your summary, with why you think it's wrong.
- Touch only the files the plan lists. If another file must change, change it and record
  the deviation and the reason.
- Same failure after three different attempts: stop that task, record what you tried and
  what you think the cause is, and move on if later tasks don't depend on it.
- Don't merge, push, force-push, or open pull requests unless the person asked.

## 3. Check everything fresh
Run the full check command once more after the last task. Read the output and the exit
code. Report the command and the result in numbers (for example "212 passed, 0 failed").
Never write "should pass".

## 4. Save the record
If Baton's `save_checkpoint` tool is available, save one: completed tasks, decisions and
deviations, verification (command and result), blockers, and next steps.

## 5. Finish
Print a short summary: tasks done, commits, deviations, questions, and the check result.
If Baton's `finish_step` tool is available, call it with `output` set to the plan path,
a `summary` of the above, and `outcome` `done`, or `blocked` with the reason.
