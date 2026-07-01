---
description: Launch Claude Conductor — the server (:4000) + the web dashboard (Vite)
allowed-tools: Bash
argument-hint: "[work-dir]  (defaults to the current folder)"
---
Launch Claude Conductor for me — the coordination **server** (:4000) and the **web
dashboard** (Vite). The conductor itself is THIS Claude Code session; queued web commands
run in a `/conductor-watch` terminal.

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

1. **Refuse if already running** — assume it isn't:
   `curl -sf -o /dev/null http://localhost:4000/conductor/goals && echo UP || echo DOWN`
   - **UP** → **error**: "A conductor server is already running on :4000 — `/stop-conductor`
     first (or open http://localhost:5173)." Stop; do not start a second one.

2. **Start it in the background** (do not block):
   `cd "$CONDUCTOR_DIR" && WORK_DIR='<resolved-abs-path>' npm run dev`

3. Wait until Vite prints its local URL (usually http://localhost:5173, or :5174 if busy).
   Tell me that URL and which WORK_DIR it's using. Keep the process running.
