---
name: deploy
description: Ships finished, tested work the way this repo ships: a pull request, a release, or a deploy command. Checks the work is ready, prepares everything, asks before anything leaves the machine, then watches CI or the deploy and reports. Use when the work is done and tested, or when Baton runs the deploy step.
argument-hint: "[pr | release | deploy] [mode=auto]"
disable-model-invocation: true
---

Get finished work to where it goes, safely. Pushing, publishing, deploying, and merging
reach other people and are hard to undo: prepare everything first, then ask.

Input: $ARGUMENTS
Optional: `pr`, `release`, or `deploy` to pick the method. `mode=auto` means Baton runs
this as the last step of a flow: prepare and stop before anything outward-facing.

```
- [ ] 1 Ready checked     - [ ] 2 Method found     - [ ] 3 Prepared
- [ ] 4 Approved          - [ ] 5 Shipped          - [ ] 6 Watched and reported
```

## 1. Check it's ready
- `git status`: everything is committed; nothing unrelated is mixed in.
- The test step's verdict (`.tam/runs/<task id>/test.md`) says done. If there is none or
  it says not done, stop: run `/baton:test` first.
- Run the repo's full check once more and record the result. It must pass.
- If this is a Baton subtask, it ships by landing in its parent, which Baton does on
  `submit_handoff`; call `submit_handoff` (outcome `completed`) and finish here.

## 2. Find how this repo ships
Use the first that applies, and say which you found:
1. What the input asked for.
2. The repo's own instructions: CLAUDE.md, CONTRIBUTING, README "release" or "deploy".
3. Signals: a release workflow or `CHANGELOG` with versions (release); `vercel.json`,
   `netlify.toml`, `fly.toml`, a deploy script or Makefile target, or a deploy workflow
   (deploy); a remote and `gh` available (pull request).
4. Otherwise: a pull request to the default branch.
Never invent a deploy target. If the method is unclear, ask.

## 3. Prepare
- Pull request: the branch name, a title (imperative, about 50 characters), and a body
  from `baton recap <task id>` (what changed, decisions, how it was checked). Note what a
  reviewer should look at first.
- Release: the next version (follow the repo's scheme), the changelog entry, and the
  exact commands the repo uses to tag and publish.
- Deploy: the exact command, the environment it targets, and how to check it worked
  (health URL, smoke command), plus how to roll back.
Show the prepared plan: every command you will run, in order.

## 4. Get approval
Ask the person to approve the exact commands. Push, open a PR, tag, publish, deploy, or
merge only after a clear yes, and only what they approved.
- `mode=auto`: don't ask and don't ship. Call `finish_step` with `outcome` `done`, the
  prepared plan as `summary`, and say: "Ready to ship: run `/baton:deploy` to go."
- Never force-push, never push to or merge into the default branch directly, and never
  skip hooks or checks, unless the person explicitly asks for that specific action.

## 5. Ship
Run the approved commands one at a time, reading each result before the next. If one
fails, stop, show the error, and don't retry with different flags on your own.

## 6. Watch and report
- Pull request: watch its checks (`gh pr checks --watch`); report the URL and the result.
  If a check fails, read its log and say what failed and why.
- Release or deploy: run the check from step 3 (health URL, smoke command) and report it.
Print what shipped, where, and the check results. Save a checkpoint if Baton's
`save_checkpoint` is available. If Baton's `finish_step` tool is available, call it with
`output` set to the PR, release, or deploy URL, a `summary`, and `outcome` `done`, or
`blocked` with what failed.
