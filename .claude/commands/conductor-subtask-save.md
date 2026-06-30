---
description: Save this terminal's subtask and send it to the main conductor to integrate
allowed-tools: Read, Write, Edit, Bash(node:*), Bash(curl:*)
---
This terminal owns a subtask (created with `/conductor-subtask`). Make sure its
`<slug>.md` reflects the latest plan (write it if we've changed anything), then flag it
for the main conductor to read and integrate.

Run:
```
node -e 'fetch("http://localhost:4000/conductor/subtask/save",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `OK {...}` → tell me it's saved and queued; the main conductor can `/conductor-integrate`.
  Keep working in this terminal (use `/conductor-subtask-close` when fully done).
- `ERR` → relay it (e.g. this terminal doesn't own a subtask — run `/conductor-subtask`).
- `UNREACHABLE` → the server isn't running; tell me to `/run-conductor`.
