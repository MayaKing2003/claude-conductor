---
description: Generate proposed line-by-line code changes for the open goal (proposal only)
allowed-tools: Read, Grep, Glob, Write, Bash(node:*), Bash(curl:*)
---
Generate PROPOSED line-by-line code changes from the open goal's plan — a proposal doc only.
**Do NOT edit source files.**

1. `node -e 'fetch("http://localhost:4000/conductor/open").then(async r=>{const j=await r.json();console.log(r.ok?("OK "+JSON.stringify({byFile:j.changesByFilePath,bySub:j.changesBySubtaskPath})):("ERR "+JSON.stringify(j)))}).catch(e=>console.log("UNREACHABLE "+e.message))'` — ERR/UNREACHABLE → relay, stop.
2. Read the goal doc + saved subtask docs; derive concrete edits (target file path + a unified diff or before/after per change), scoped to the plan.
3. Write TWO proposal docs (never touch source): `byFile` grouped by file, `bySub` the same changes grouped by subtask. One-line confirm. (Applying is not built.)
