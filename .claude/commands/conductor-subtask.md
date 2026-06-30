---
description: Plan a subtask of the open goal in THIS terminal — reopen / from a suggestion / new
argument-hint: "[subtask title to reopen | suggested-subtask title | new description]"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(node:*), Bash(curl:*)
---
Plan a **subtask** of the currently-open goal, in your own terminal — **not** the main
conductor session (the server rejects that). This terminal **owns** the subtask:
`/conductor-subtask-save`, `/conductor-close`, and `/conductor-sync` act on it.

Optional argument: $ARGUMENTS

1. **Register** the subtask. The server resolves the argument: an **existing saved subtask**
   title → reopen it; a **suggested-subtask** title → plan from that suggestion; otherwise a
   **new** subtask described by the argument; empty → the first unused suggestion.
   ```
   CONDUCTOR_ARG='<argument or empty>' node -e 'fetch("http://localhost:4000/conductor/subtask",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID,arg:(process.env.CONDUCTOR_ARG||"").trim()||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `ERR "Run /conductor-subtask in a separate terminal…"` → you ran it in the main session;
     relay and stop.
   - `ERR` (no goal open / no suggestions left) → relay. `UNREACHABLE` → `/run-conductor`. Stop.
   - `OK {...}` → note `title`, `description`, `reopen`, `subtaskPath`, `parentDocPath`.

2. **Label this terminal:** `printf '\033]0;🎼 Conductor (subtask) — <title>\007'`

3. **Read the parent goal doc** (`parentDocPath`) for context (a snapshot; `/conductor-sync`
   later to refresh).

4. **Plan:**
   - if `reopen` is true → read the existing `subtaskPath` (`<title>.md`) and continue refining it.
   - otherwise → write a step-by-step plan with **code-level change ideas** (files/functions,
     what to add/modify, the approach — not every exact line) to `subtaskPath`.
   Print it (by title, no slug); refine by talking to me.

5. When ready: **`/conductor-subtask-save`** (send it back, keep working) or **`/conductor-close`**
   (save + finish this subtask).
