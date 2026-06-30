---
description: Launch the Claude Conductor app (server :4000 + web UI), targeting a repo
allowed-tools: Bash
argument-hint: "[repo-path]  (defaults to the current repo)"
---
Launch Claude Conductor for me, pointed at the right repo.

The Claude Conductor clone lives at `${CONDUCTOR_DIR:-$HOME/code/claude-conductor}`.
Use that as CONDUCTOR_DIR throughout (so `CONDUCTOR_DIR=/path/to/clone` overrides it
for clones in a non-default location).

**First, capture the directory I invoked this from** — run `pwd` and save it as
INVOKE_DIR *before* you `cd` anywhere else.

**Resolve WORK_DIR:**
- If `$ARGUMENTS` is non-empty, that's the target repo. Expand a leading `~` and
  resolve it to an absolute path. Confirm the path exists (error out clearly if not).
- Otherwise, use INVOKE_DIR (the repo I'm currently in) as WORK_DIR.

The conductor researches WORK_DIR read-only and writes history under
`<WORK_DIR>/claude-conductor/goal-history/`. Pointing it at the same repo I'm
working in is what lets `/conductor-goal`'s session fork line up.

Then:

1. **Reuse check** — is a server already up on :4000?
   `curl -sf -o /dev/null http://localhost:4000/goals && echo UP || echo DOWN`
   - If **UP**: do **not** start a second instance. Tell me it's already running and
     give me the web URL (http://localhost:5173, or :5174). Note that it's serving
     whatever WORK_DIR it was originally launched with — if that isn't my target
     repo, I'll need to stop it first (`/stop-conductor`, or `lsof -i :4000` to find
     the PID) and re-run this command.

2. **If DOWN, start it in the background** from the conductor clone, passing the
   resolved WORK_DIR (do not block waiting on it):
   `cd "${CONDUCTOR_DIR:-$HOME/code/claude-conductor}" && WORK_DIR='<resolved-abs-path>' npm run dev`

3. Wait until Vite prints its local URL (usually http://localhost:5173, or :5174 if
   5173 is busy).

4. Tell me the exact URL to open **and** which WORK_DIR it's exploring. Keep the
   process running.
