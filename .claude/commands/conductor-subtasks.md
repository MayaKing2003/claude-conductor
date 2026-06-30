---
description: List all subtasks currently open in a terminal (across goals)
allowed-tools: Bash(node:*), Bash(curl:*)
---
List every subtask still open in some terminal, and which goal each is attached to.

Run:
```
node -e 'fetch("http://localhost:4000/conductor/subtasks").then(async r=>{const j=await r.json();if(!j.ok){console.log("ERR "+JSON.stringify(j));return}if(!j.subtasks.length){console.log("(no open subtasks)");return}console.log("open goal: "+(j.openSlug||"(none)"));for(const s of j.subtasks)console.log(`  ${s.subtaskSlug}  →  ${s.goalSlug}${s.open?" (open goal)":""}`)}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `UNREACHABLE` → the server isn't running; tell me to `/run-conductor`.
- Otherwise print the list: each `subtask → goal`, marking ones attached to the
  currently-open goal. (Subtasks stay attached to the goal they were created under, even
  if a different goal is now open.)
