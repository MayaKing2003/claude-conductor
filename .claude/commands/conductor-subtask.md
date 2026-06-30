---
description: Plan a subtask of the open Conductor goal in THIS Claude Code session
argument-hint: "[subtask description]  (omit to take the first suggested subtask)"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(node:*), Bash(curl:*)
---
You are planning a **subtask** of the currently-open Conductor goal, in your own terminal.
This terminal **owns** the subtask — `/conductor-subtask-save`, `-close`, and
`/conductor-sync` act on it automatically (no slug needed).

Optional description: $ARGUMENTS

1. **Register the subtask.** Pass this session id so the server can tie the subtask to this
   terminal. If you have a description, also generate a concise title and pass it. With no
   description, the server assigns the **first unused suggested subtask** from the goal.
   ```
   CONDUCTOR_DESC='<description or empty>' CONDUCTOR_TITLE='<title or empty>' node -e 'fetch("http://localhost:4000/conductor/subtask",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID,description:(process.env.CONDUCTOR_DESC||"").trim()||undefined,title:(process.env.CONDUCTOR_TITLE||"").trim()||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → `/run-conductor`. `ERR` → relay (e.g. no goal open; no suggestions
     left — pass a description). Stop.
   - `OK {...}` → note `slug`, `title`, `description`, `subtaskPath`, `parentDocPath`.

2. **Read the parent goal doc** (`parentDocPath`) for context. It's a snapshot — it won't
   update on its own; run `/conductor-sync` later to pull the parent's latest plan.

3. **Think & plan this subtask.** Write a step-by-step plan to `subtaskPath` (`<slug>.md`)
   that includes **code-level change ideas** — which files/functions are involved, what to
   add or modify, and the approach — but NOT every exact line. Print it for me, then refine
   by talking to me (keep `<slug>.md` updated).

4. When ready: **`/conductor-subtask-save`** (send it back, keep working) or
   **`/conductor-subtask-close`** (save + finish this subtask).
