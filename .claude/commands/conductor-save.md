---
description: Save the current session — this terminal's subtask, or the open goal
allowed-tools: Read, Write, Edit, Bash(node:*), Bash(curl:*)
---
Save (without closing) whatever this terminal is conducting.

1. Make sure the doc reflects the latest plan (write it if we changed anything).
2. `node -e 'fetch("http://localhost:4000/conductor/save",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'`
   - `kind:"subtask"` → saved + queued for integration; keep working.
   - `kind:"goal"` → goal doc saved.
   - ERR → relay. UNREACHABLE → `/run-conductor`.
