---
description: Save + close this terminal's subtask (send it back and finish)
allowed-tools: Read, Write, Edit, Bash(node:*), Bash(curl:*)
---
Finish this terminal's subtask: make sure its `<slug>.md` reflects the final plan (write
it), then save + close it (queues it for the main conductor and releases this terminal's
ownership).

Run:
```
node -e 'fetch("http://localhost:4000/conductor/subtask/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `OK {...}` → tell me the subtask is saved + closed; the main conductor can
  `/conductor-integrate` it. This terminal no longer owns a subtask.
- `ERR` → relay it (e.g. this terminal doesn't own a subtask).
- `UNREACHABLE` → the server isn't running; tell me to `/run-conductor`.
