---
description: Open a Claude Conductor goal in THIS session — reopen it if it exists, else create it
argument-hint: "<goal title to reopen | description of a new goal>"
allowed-tools: Read, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
This terminal becomes the **main** conductor session. One goal open at a time.

Argument: $ARGUMENTS

1. Does the argument name an existing goal? `node -e 'fetch("http://localhost:4000/conductor/goals").then(async r=>{const j=await r.json();console.log(JSON.stringify((j.goals||[]).map(g=>g.title)))}).catch(e=>console.log("UNREACHABLE "+e.message))'` — UNREACHABLE → `/run-conductor`, stop. Match a title (case-insensitive) → **reopen**; else **create** (arg is the description).
2. Branch: `git rev-parse --abbrev-ref HEAD 2>/dev/null || true`. New goal → pick a concise title (≤50).
3. `CONDUCTOR_TITLE='<title>' CONDUCTOR_BRANCH='<branch or empty>' node -e 'fetch("http://localhost:4000/conductor/goal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:process.env.CONDUCTOR_TITLE,branch:(process.env.CONDUCTOR_BRANCH||"").trim()||null,sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'` — ERR → relay, stop. OK → note `kind`, `goalDocPath`.
4. Label the terminal: `printf '\033]0;Conductor (main) — <title>\007'`
5. **created** → write only the premise to `goalDocPath`: `# <title>` then `> <description>`. Do NOT explore, plan, or generate sections/suggestions — those are on demand (`/conductor-section`, `/conductor-suggest`). Say it's open in one line.
   **reopened** → read `goalDocPath`; print its sections. If `pending` > 0, say to `/conductor-integrate`.
