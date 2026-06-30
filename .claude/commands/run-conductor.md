---
description: Start the Claude Conductor server (coordination store on :4000)
allowed-tools: Bash
argument-hint: "[work-dir]  (defaults to the current folder)"
---
Start the Claude Conductor **server** for me — a small coordination/state store. The
conductor itself is THIS Claude Code session.

**Resolve CONDUCTOR_DIR (the conductor clone) — no hardcoded paths:**
- If the `CONDUCTOR_DIR` env var is set, use it.
- Otherwise derive it from this command's own symlink (created by `npm run setup`):
  ```bash
  LINK=$(readlink ~/.claude/commands/run-conductor.md 2>/dev/null) \
    && CONDUCTOR_DIR=$(cd "$(dirname "$LINK")/../.." && pwd)
  ```
- If that doesn't yield a directory containing `package.json`, tell me to run
  `npm run setup` from the conductor clone (or set `CONDUCTOR_DIR`) and stop.

**Capture the directory I invoked this from** — run `pwd` as INVOKE_DIR *before* any `cd`.

**Resolve WORK_DIR:** if `$ARGUMENTS` is non-empty, that's the target folder (expand a
leading `~`, make it absolute, confirm it exists); otherwise use INVOKE_DIR. Goal history
lives under `<WORK_DIR>/claude-conductor/goal-history/`.

Then:

1. **Reuse check** — is the server already up?
   `curl -sf -o /dev/null http://localhost:4000/conductor/goals && echo UP || echo DOWN`
   - **UP** → tell me it's already running. Note it serves whatever WORK_DIR it was
     launched with — if that's not my target folder, stop it (`/stop-conductor`) and re-run.

2. **If DOWN, start it in the background** (do not block):
   `cd "$CONDUCTOR_DIR" && WORK_DIR='<resolved-abs-path>' npm run dev`

3. Confirm it's listening on `http://localhost:4000` and tell me which WORK_DIR it's using.
   Keep the process running.
