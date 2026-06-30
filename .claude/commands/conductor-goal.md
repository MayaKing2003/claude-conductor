---
description: Open a Claude Conductor goal in THIS session — reopen it if it exists, else create + plan it
argument-hint: "<goal title to reopen | description of a new goal>"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
Open a goal as the conductor in THIS Claude Code session. **One goal is open at a time** —
if a goal is already open the server refuses; I must `/conductor-close` it first.

Argument: $ARGUMENTS

1. **Reopen or create?** Fetch the goal list and check whether my argument names an existing goal:
   ```
   node -e 'fetch("http://localhost:4000/conductor/goals").then(async r=>{const j=await r.json();console.log(JSON.stringify((j.goals||[]).map(g=>({slug:g.slug,title:g.title}))))}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → tell me to `/run-conductor`. Stop.
   - If my argument matches an existing goal's **title** (case-insensitive) or slug → this is a
     **reopen** (use that goal's title). Otherwise it's a **new** goal and my argument is its description.

2. **Detect the git branch** (empty if not a repo): `git rev-parse --abbrev-ref HEAD 2>/dev/null || true`

3. **Call the server** — it reopens if the slug exists, else creates; either way it refuses while a
   goal is open. For a new goal, generate a concise title (≤ 50 chars) from the description.
   ```
   CONDUCTOR_TITLE='<existing title to reopen, or your generated title>' CONDUCTOR_BRANCH='<branch or empty>' node -e 'fetch("http://localhost:4000/conductor/goal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:process.env.CONDUCTOR_TITLE,branch:(process.env.CONDUCTOR_BRANCH||"").trim()||null})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `ERR "Close the current goal first…"` → relay it and stop.
   - `OK {...}` → note `kind`, `slug`, `goalDocPath`, `suggestionsPath`, `branch`, `stage`, `pending`.

4. **If `kind: "reopened"`:**
   - Check out its branch if safe: if `branch` is set, `git rev-parse --verify "$branch"` succeeds,
     and `git status --porcelain` is empty (clean) → `git checkout "$branch"`; otherwise warn + skip.
   - Read `goalDocPath` and print the existing plan. If `pending` is non-empty, tell me to
     `/conductor-integrate`.

5. **If `kind: "created"`:** explore/think about what accomplishing the goal needs — prioritize what
   matters for THIS task (you're not limited to the current repo; skip deep filetree mapping for
   greenfield work). Then write the goal doc to `goalDocPath` with these sections:
   `## Summary` / `## Step-by-step plan` / `## Suggested subtasks`, and write `suggestionsPath` as
   STRICT JSON `[{"title","description"}]` mirroring the suggested subtasks. Print the plan; refine
   afterward by talking to me (edit `<slug>.md`).
