---
description: Plan a subtask of the open goal in THIS terminal — index / reopen / new
argument-hint: "[N (suggested subtask #) | subtask title to reopen | new description]"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(node:*), Bash(curl:*)
---
Plan a subtask of the open goal — in a terminal **other than the main one** (the server
rejects the main session). This terminal owns it.

1. Register. The server resolves `arg`: a **number N** → suggested subtask #N; a **saved
   subtask title** → reopen it; else a **new** subtask described by `arg`; empty → the first
   unused suggestion.
   `CONDUCTOR_ARG='<argument or empty>' node -e 'fetch("http://localhost:4000/conductor/subtask",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID,arg:(process.env.CONDUCTOR_ARG||"").trim()||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'`
   - ERR (main session / no goal / no suggestions) → relay. UNREACHABLE → `/run-conductor`. Stop.
   - OK → note `title`, `reopen`, `subtaskPath`, `parentDocPath`.
2. Label the terminal: `printf '\033]0;Conductor (subtask) — <title>\007'`
3. Read `parentDocPath` for context (a snapshot; `/conductor-sync` to refresh later).
4. `reopen` → read `subtaskPath` and continue; else write a step-by-step plan with **code-level
   change ideas** (files/functions, what to add/modify) to `subtaskPath`. Scope exploration to
   the subtask; keep it terse.
5. When ready: **`/conductor-save`** (send back, keep working) or **`/conductor-close`** (save + finish).
