---
allowed-tools: Bash(node:*), Bash(curl:*)
description: Add a subtask to the open Conductor goal, seeded with this session's exploration
---

Add a subtask to the goal currently open in **Claude Conductor**
(`http://localhost:4000`), seeded with **this terminal session's exploration** so
the explorer inherits what you've already explored here.

The request below is in the form `<title>: <what to investigate>`.

Subtask request: $ARGUMENTS

Do this now:

1. Split the request at the first colon into `title` (before) and `description`
   (after). If there's no colon, use the whole thing as the title and leave the
   description empty.

2. Run **one** Bash command that POSTs JSON to `http://localhost:4000/subtasks`
   with:
   - `seedSessionId`: the value of the `CLAUDE_CODE_SESSION_ID` environment variable
   - `title` and `description` from step 1

   Pass `title`/`description` via inline environment variables (so quoting is
   always safe), for example:

   ```
   CONDUCTOR_TITLE='<title>' CONDUCTOR_DESC='<description>' node -e 'fetch("http://localhost:4000/subtasks",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({seedSessionId:process.env.CLAUDE_CODE_SESSION_ID,title:process.env.CONDUCTOR_TITLE,description:process.env.CONDUCTOR_DESC||""})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

3. Report the result:
   - On success, give the **subtask slug** and tell me to watch it in the
     Conductor's Subtasks panel.
   - `UNREACHABLE` → the server isn't running (`npm run dev` in `claude-conductor`,
     `WORK_DIR` = this repo).
   - `ERR` → relay it (common cases: no goal is open yet, or the conductor's
     initial exploration hasn't finished — wait for it, then retry).
