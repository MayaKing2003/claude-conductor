---
description: Close the current conductor session — this terminal's subtask, or the open goal
allowed-tools: Read, Write, Edit, Bash(node:*), Bash(curl:*)
---
Close whatever this terminal is conducting:
- If this terminal **owns a subtask** (you ran `/conductor-subtask` here) → it closes that
  subtask: saves it and queues it for the main session to integrate.
- Otherwise → it closes the **open goal** (the main session): finalize its plan doc and
  release the open slot.

(To stop the whole server, use **`/stop-conductor`** instead.)

1. Tell the server to close:
   ```
   node -e 'fetch("http://localhost:4000/conductor/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → server not running; tell me to `/run-conductor`. Stop.
   - `ERR` → relay it (e.g. nothing to close — no owned subtask and no open goal). Stop.
   - `OK {...}` → note `kind` and the path(s).

2. **Finalize the doc** for what you closed:
   - `kind: "subtask"` → make `subtaskPath` (`<slug>.md`) a complete, self-contained record
     of the subtask plan (write it now). Tell me it's saved + closed; the main session can
     `/conductor-integrate` it.
   - `kind: "goal"` → make `goalDocPath` (`<slug>.md`) the final version of the plan
     (ensure `## Summary` / `## Step-by-step plan` / `## Suggested subtasks` are current).
     Tell me the goal is closed. If `parked` is non-empty, warn that those subtask
     terminals are still open and should be closed there (`/conductor-close` in each).
