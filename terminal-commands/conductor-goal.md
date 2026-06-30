---
allowed-tools: Bash(node:*), Bash(curl:*)
description: Hand this terminal session's exploration to Claude Conductor and open a new goal
---

Open a new goal in **Claude Conductor** (running locally on `http://localhost:4000`),
seeding it with **this terminal session's exploration** so the conductor inherits
everything you've already explored here — it forks this session instead of
re-exploring from scratch.

Do this now:

1. Run **one** Bash command that POSTs JSON to `http://localhost:4000/goals/auto`
   with these fields:
   - `seedSessionId`: the value of the `CLAUDE_CODE_SESSION_ID` environment variable
   - `focus`: the goal focus text below (may be empty)

   Goal focus: $ARGUMENTS

   Use `node` for safe JSON encoding and pass the focus through an environment
   variable you set inline (so quoting is always safe), for example:

   ```
   CONDUCTOR_FOCUS='<the focus text, properly escaped>' node -e 'fetch("http://localhost:4000/goals/auto",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({seedSessionId:process.env.CLAUDE_CODE_SESSION_ID,focus:(process.env.CONDUCTOR_FOCUS||"").trim()||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

2. Report the result to me:
   - On success, give the **goal slug** it created and tell me to switch to the
     Conductor browser tab to watch it draft the goal.
   - If the output starts with `UNREACHABLE`, tell me the conductor server isn't
     running — I need to start it with `npm run dev` in the `claude-conductor`
     folder, with `WORK_DIR` pointing at **this** repo (so the session fork lines up).
   - If it starts with `ERR`, relay the message (e.g. a goal is already open — I
     must close it first).
