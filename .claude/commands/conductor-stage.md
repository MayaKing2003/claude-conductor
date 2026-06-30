---
description: Advance or step back the open Conductor goal's stage (Plan→Write→Test→Deploy)
argument-hint: "advance | back"
allowed-tools: Bash(node:*), Bash(curl:*)
---
Move the **open** goal through the stages **Plan → Write → Test → Deploy**, one step at a
time (`back` steps to the previous stage). Only one goal may be past Plan at a time.

Argument: $ARGUMENTS  — `back` (or "prev"/"previous") steps back; anything else advances.

POST to `http://localhost:4000/conductor/stage` (omit slug → the open goal):
```
CONDUCTOR_DIR='<advance|back>' node -e 'fetch("http://localhost:4000/conductor/stage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({dir:process.env.CONDUCTOR_DIR})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `OK` → tell me the open goal's new stage.
- `ERR` → relay it (already at the first/last stage, or another goal is in
  Write/Test/Deploy and must be moved back to Plan first).
- `UNREACHABLE` → the server isn't running; tell me to `/run-conductor`.
