---
name: write
description: Builds the change a plan describes, task by task, in the repo's own style, with a failing test first where one fits and the repo's checks passing at the end. Splits independent work into parallel subtasks when that pays off. Use after a plan exists, or when Tandem runs the write step.
argument-hint: "[plan path] [mode=auto]"
disable-model-invocation: true
---

**Runs when:** the person types `/tandem:write [plan]`, picks `write` with `s` in Tandem's
sidebar, or runs `tandem step <task> write`; or a flow reaches its write step
(`mode=auto`). Never on its own.

Build what the plan says, in the repo's style, and leave the repo passing its own checks.
The output is the code changes (commits); nothing else is written.

Input: $ARGUMENTS
Find the plan, taking the first that exists, and say which you used:
1. A plan file the input names (usually `plans/<n>-<slug>.md`).
2. A plan written out in the input itself.
3. A plan from this session's recent messages, or the newest file in `plans/` for this
   task.
4. The task's instructions (`get_task_context`), if there is no plan at all.
`mode=auto` means Tandem runs this as a flow step: don't stop to ask between tasks.

```
- [ ] 1 Plan, style, and repo state read   - [ ] 2 Parallel work split off (if any)
- [ ] 3 Tasks built in order               - [ ] 4 Full check run fresh
- [ ] 5 Checkpoint saved                   - [ ] 6 Finished
```

## 1. Before writing
- Read the plan fully and the repo's rules (CLAUDE.md, AGENTS.md, CONTRIBUTING).
- Read `.tandem/style.md` if it exists. Its `Documentation mode` line says which
  documentation section applies (humans or agents); follow that one and "Both modes".
  The guide's rules are defaults: when you depart from one, give the reason in the
  commit message. Where the guide is silent, match the surrounding code.
- `git status`: modified files the plan doesn't mention aren't yours; leave them alone.
  Work on the task's branch; on the default branch, create one named
  `<task-id>-<slug>` (for example `12-login-page`).
- Know the repo's check command and whether it passed before you started.

## 2. Split off parallel work (only when it pays off)
If the plan marks tasks that touch separate code and each is more than a few minutes of
work, hand each to a subtask with Tandem's `delegate_task`: complete instructions (the
task text from the plan, its files, its verify command), and `flow: "write-test"` if
that flow exists, so the subtask builds and checks its part. Keep the rest yourself.
Small or tightly connected tasks are faster done in order here.

While subtasks run, Tandem keeps everyone's writes apart:
- Each edit claims the top-level function, class or constant it falls in (or the import
  block) until your work lands. Rewriting a whole existing file, or an edit spanning two
  of them, claims the whole file, so prefer small Edits inside one declaration.
- A write can be refused with a reason ("#7 is changing parse in src/x.ts", "your writes
  are paused"). That is Tandem's turn-taking, not an error. Work on other code, or finish
  what you can and end your turn; Tandem tells you when you can go on.
- Never get around a refusal by writing the file another way (shell, scripts).
- When told it's your turn, the landed work is already merged into your branch: re-read
  the files you're about to change before editing them.
- If asked to resolve a merge conflict, merge the named branch, keep both sides' intent,
  run the checks, commit, and hand back again.

## 3. Build each task in order
1. If the task changes behavior a test can see, write that test first and run it. It
   must fail for the expected reason (the behavior is missing), not a typo or import.
2. Make the smallest change that makes it pass, in the repo's style. Comment the way the
   documentation mode says; never write a comment that claims more than the code does.
3. Run the task's verify command, then the repo's check command.
4. Commit with a message that says what changed (and why, if it isn't obvious).

Rules while building:
- Never edit an existing test to make it pass. A test that looks wrong stays as it is
  and goes under "Questions" in your summary, with why.
- Touch only the files the plan lists. If another must change, change it and record
  the deviation and the reason.
- The same failure after three different attempts: stop that task, record what you
  tried and what you think the cause is, and move on if later tasks don't depend on it.
- Don't merge to the default branch, push, or open pull requests; that is the deploy step.

## 4. Check everything fresh
After the last task (and after any subtasks have landed), run the full check command
once more. Read the output and the exit code. Report the command and the result in
numbers ("212 passed, 0 failed"). Never write "should pass".

## 5. Save the record
If Tandem's `save_checkpoint` tool is available, save one: completed tasks, decisions and
style deviations, verification (command and result), blockers, and next steps.

## 6. Finish
Typed by a person: print a short, plain checkpoint they can read in ten seconds:
- What changed, in two to four bullets (behavior, not file lists).
- Against the plan: "as planned", or each deviation in one line with its reason.
- The check result in numbers, and any question.
In `mode=auto`, print only the check result line; the details go in `finish_step`. If Tandem's `finish_step` tool is available, call it with `output` set to
the plan path, a `summary` of the above, and `outcome` `done`, or `blocked` with the
reason.
