---
description: Add a subtask to the open Conductor goal from THIS session, with a Claude-generated title
argument-hint: "[subtask-description]  (optional — omit to use this session)"
allowed-tools: Bash
---
Add a subtask to the goal currently open in **Claude Conductor**
(`http://localhost:4000`) from **this terminal session**. Seed it with this session
so the explorer inherits everything I've explored here — no re-exploration.

Optional subtask description: $ARGUMENTS

1. **Decide the title and description yourself** — do not ask me:
   - **Description:** if the subtask description above is non-empty, use it verbatim.
     Otherwise synthesize a one- or two-sentence description of what this subtask
     should investigate, from what I've explored in THIS session.
   - **Title:** a concise label — **≤ 50 characters**, no trailing period. Derive it
     from the description if one was given, otherwise from this session's focus.
     E.g. "Trace token refresh path".

2. Add the subtask, seeding it with this session id:

   ```bash
   curl -sS -X POST http://localhost:4000/subtasks \
     -H 'content-type: application/json' \
     -d "$(jq -nc --arg t "TITLE_HERE" --arg d "DESCRIPTION_HERE" \
              --arg s "$CLAUDE_CODE_SESSION_ID" \
              '{title:$t, description:$d, seedSessionId:$s}')"
   ```

3. Report the server's response:
   - `{"ok":true,"slug":"…"}` → tell me the **title** you chose and the subtask slug;
     I can watch it in the Conductor's Subtasks panel.
   - `{"error":"Open a goal …"}` → no goal is open yet; I must open one first
     (`/conductor-goal`).
   - `{"error":"Wait for the conductor's initial exploration …"}` → the conductor's
     initial exploration hasn't finished; wait for it, then retry.
   - connection refused → the server isn't running; tell me to run `/run-conductor`.
