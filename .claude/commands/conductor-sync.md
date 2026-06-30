---
description: Refresh this subtask terminal with the parent goal's latest plan
allowed-tools: Read, Bash(node:*), Bash(curl:*)
---
Your subtask forked a **snapshot** of the parent goal's plan when it started and doesn't
get live updates. Pull the parent goal's current plan and re-read it.

Run:
```
node -e 'fetch("http://localhost:4000/conductor/sync",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const j=await r.json();if(j.ok){console.log("OK goal="+j.goalSlug);console.log(j.doc||"(parent doc empty)")}else console.log("ERR "+JSON.stringify(j))}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `OK` → read the printed parent plan and reconcile your subtask plan with it (note any
  changes that affect this subtask).
- `ERR` → relay it (e.g. this terminal doesn't own a subtask).
- `UNREACHABLE` → tell me to `/run-conductor`.
