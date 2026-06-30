---
description: Create a new Claude Conductor goal from THIS terminal session, with a Claude-generated title
argument-hint: "[goal-description]  (optional — omit to use this session)"
allowed-tools: Bash
---
Create a new goal in the running Claude Conductor (`http://localhost:4000`) from
**this terminal session**. Seed it with this session so the goal forks everything
I've explored here — it's automatically focused on this session, no re-exploration.

Optional goal description: $ARGUMENTS

1. **Decide the title and description yourself** — do not ask me:
   - **Description:** if the goal description above is non-empty, use it verbatim.
     Otherwise synthesize a one- or two-sentence description from everything I've
     explored in THIS session (the repo, files, and context).
   - **Title:** a concise, unique label — **≤ 50 characters**, no trailing period.
     Derive it from the description if one was given, otherwise from this session's
     focus. E.g. "Trace auth token flow".

2. Create the goal, seeding it with this session id:

   ```bash
   curl -sS -X POST http://localhost:4000/goals \
     -H 'content-type: application/json' \
     -d "$(jq -nc --arg t "TITLE_HERE" --arg d "DESCRIPTION_HERE" \
              --arg s "$CLAUDE_CODE_SESSION_ID" \
              '{title:$t, description:$d, seedSessionId:$s}')"
   ```

3. Report the server's response:
   - `{"ok":true,"slug":"…"}` → tell me the **title** you chose and the goal slug;
     it's now open and the conductor is drafting a plan (seeded from this session).
     I can watch it in the conductor web UI.
   - `{"error":"… already exists"}` → the title is taken; pick a different one and retry.
   - `{"error":"Close the current goal …"}` → a goal is already open; I must close it
     first (only one goal runs at a time).
   - connection refused → the server isn't running; tell me to run `/run-conductor`.
