---
name: deploy
description: Ships finished, tested work with exact commands in a fixed order. By default a GitHub pull request (review the diff, commit, rebase, push, PR, CI green, merge on approval, optional release, verify); a repo's own .tandem/deploy.md replaces those steps. Use when the work is done and tested, or when Tandem runs the deploy step.
argument-hint: "[group | task ids] [release] [mode=auto]"
disable-model-invocation: true
---

**Runs when:** the person types `/tandem:deploy`, picks `deploy` with `s` in Tandem's sidebar,
or runs `tandem step <task> deploy`; or a flow reaches its deploy step (`mode=auto`). Never
on its own.

Ship the pull request for this session's Tandem task (or for a group of connected tasks),
then print where each PR stands. Run the steps in order. Read each command's result
before the next; if one fails, stop and show the error instead of retrying with
different flags.

Input: $ARGUMENTS
`release`: also do step 7. `mode=auto`: Tandem runs this as a flow step; stop before step
6 (merging needs the person). `group`, or several task ids (`#12 #13`): ship several
connected tasks together (see "Several connected tasks" below).

**This repo's own steps come first.** If `.tandem/deploy.md` exists, follow it exactly
instead of steps 1-8 (keep the rules at the end). It's where a team writes its policy;
the steps below are the default for a GitHub repo.

**A Tandem subtask doesn't deploy:** it lands in its parent. Commit your work (steps 2
and 3), then:
- In a flow (Tandem's `finish_step` tool is available and a step is open): call
  `finish_step` with `outcome` `done` and summary "Subtask: deploying is left for the
  parent." Don't call `submit_handoff`; the flow sends the handoff when it ends.
- Not in a flow: call `submit_handoff` (outcome `completed`) and finish.

`<main>` below is the default branch: `git symbolic-ref --short refs/remotes/origin/HEAD`
without `origin/` (usually `main`). `<check>` is the repo's full check (CLAUDE.md, README,
or package scripts; for example `npm run check`).

## Several connected tasks
With `group`, the group is this task plus its subtasks and the tasks chained to it that
aren't closed yet (`tandem list` shows subtasks under their parent, and `⧗ after #n` on a
task chained to #n).
With task ids, it's exactly those. Then:
1. Order them so a task comes after any it waits for or builds on.
2. For each, in that order, run steps 1-5 on its own branch (`tandem show <id>` names it).
   Each PR body ends with "Part of a group: #<pr>, #<pr>" so reviewers see the set.
3. Step 6 asks once, listing every PR in order: "Merge PRs #a, #b, #c into <main>, in this
   order?" On a yes, merge them one at a time: after each merge, rebase the next branch
   on the new `<main>`, push, and wait for its checks before merging it.
4. Finish with the status of every PR in the group.

## 1. Ready
```sh
git branch --show-current    # must not be <main>
git status --porcelain       # only this task's changes
<check>                      # must pass
```
On `<main>`: create a task branch (`git switch -c <task-id>-<slug>`). Unrelated changes in
the tree: stop and ask. The skills' reports (`.tam/`, `test-report.md`) don't count; leave
them uncommitted. If the test step's report (`.tam/runs/<task id>/test.md`) is
missing or says not done, stop: run `/tandem:test` first.

## 2. Review the diff
```sh
git fetch origin
git diff origin/<main>...HEAD; git diff    # committed and uncommitted
git diff origin/<main>...HEAD | grep -inE '(api[_-]?key|secret|token|passw(or)?d|BEGIN [A-Z ]*PRIVATE KEY)' || true
```
Remove secrets (and say so: a pushed secret must be rotated), debug output and leftover
`debugger` / `.only` / commented-out code, and changes unrelated to the task. Never
commit the skills' reports: anything under `.tam/` (like `.tam/runs/<task id>/test.md`)
or `test-report.md`. They are notes about this work, not part of it.

## 3. Commit
```sh
git add <each file by name>    # never git add -A or .
git commit -m "<what changed, imperative, ~50 chars>" -m "<why, if not obvious>"
```

## 4. Rebase and push
```sh
git fetch origin && git rebase origin/<main>
<check>
git push -u origin HEAD        # after a rebase of a pushed branch: --force-with-lease
```
Conflicts: resolve keeping both sides' intent, `git add` the files, `git rebase --continue`.

## 5. Pull request
```sh
gh pr view --json url,number 2>/dev/null || gh pr create --base <main> --title "<title>" --body "<body>"
gh pr checks --watch
```
Body: **What** changed, **Why**, **How tested** (commands and results; `tandem recap
<task id>` has them). A failing check: `gh run view <run id> --log-failed`, fix, commit,
push, watch again. Review comments: `gh pr view --comments`; fix or answer each. The same
check failing after three fixes: stop and report it.

## 6. Merge (only with the person's approval)
Ask: "Merge PR #<n> into <main>?" On a clear yes:
```sh
gh pr merge <n> --squash --delete-branch    # or --merge / --rebase if the repo uses those
git switch <main> && git pull
```
`mode=auto`: don't ask or merge. Call `finish_step` with `outcome` `done`, `output` the PR
URL (a URL is fine where a file path would go), and summary "PR ready and green: merging needs your approval (run /tandem:deploy)."

## 7. Release (only with `release`, or when the repo's docs say every merge releases)
Show the commands and ask once before running them:
```sh
<bump the version in the repo's manifest>; git commit -am "Release v<x.y.z>"; git push
git tag v<x.y.z> && git push origin v<x.y.z>
gh release create v<x.y.z> --generate-notes
<publish command, e.g. npm publish>
```

## 8. Verify
On the merged `<main>`, run `<check>` and the repo's smoke test or health URL, if it has
one. Broken: revert with a new PR, never a push to `<main>`:
```sh
git switch -c revert-<n> && git revert -m 1 <merge commit> && git push -u origin HEAD
gh pr create --base <main> --title "Revert #<n>" --body "<what broke>"
```
then ask before merging it.

## Finish
Print a status update, one line per PR, from
`gh pr view <n> --json number,title,url,state,reviewDecision,statusCheckRollup`:
`PR #<n> <title>: <open | merged | closed> · checks <passing | failing | pending> ·
review <approved | changes requested | none> · <url>`. Then the merge commit and release
tag (if any), the step 8 result, and what's left for the person (for example "merging
needs your approval"). Save a
checkpoint if Tandem's `save_checkpoint` is available. If Tandem's `finish_step` tool is
available, call it with `output` the PR or release URL (`output` takes a file path or a
URL), a `summary`, and `outcome` `done`, or `blocked` with the failing step.

## Rules
- Never push to `<main>` directly, force-push anything but your own task branch (and then
  only `--force-with-lease`), or skip hooks (`--no-verify`) unless the person asks for
  that exact action.
- Merging, releasing, publishing, and reverting need a clear yes each time.
