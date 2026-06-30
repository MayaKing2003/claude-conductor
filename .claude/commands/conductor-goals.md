---
description: List Claude Conductor goals (stage, branch, which is open)
allowed-tools: Bash(node:*), Bash(curl:*)
---
List the goals the Conductor server knows about and print them.

Run:
```
node -e 'fetch("http://localhost:4000/conductor/goals").then(async r=>{const j=await r.json();if(!j.goals){console.log("ERR "+JSON.stringify(j));return}if(!j.goals.length){console.log("(no goals yet)");return}for(const g of j.goals)console.log(`${g.open?"● ":"  "}${g.slug}  [${g.stage}]  ${g.branch?"("+g.branch+") ":""}${g.title}`)}).catch(e=>console.log("UNREACHABLE "+e.message))'
```

- `UNREACHABLE` → the server isn't running; tell me to `/run-conductor`.
- Otherwise print the list as-is. The `●` marks the currently open goal; `[Stage]` is the
  goal's stage and `(branch)` the git branch it was created on.
