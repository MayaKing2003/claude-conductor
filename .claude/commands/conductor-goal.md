---
description: Open a Claude Conductor goal in THIS session — reopen it if it exists, else create + plan it
argument-hint: "<goal title to reopen | description of a new goal>"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
Open a goal as the conductor in THIS Claude Code session — this terminal becomes the **main**
conductor session. One goal is open at a time; if one is already open the server refuses
(`/conductor-close` it first).

Argument: $ARGUMENTS

1. **Reopen or create?** Fetch the goal list and check whether my argument names an existing goal:
   ```
   node -e 'fetch("http://localhost:4000/conductor/goals").then(async r=>{const j=await r.json();console.log(JSON.stringify((j.goals||[]).map(g=>({title:g.title}))))}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → tell me to `/run-conductor`. Stop.
   - If my argument matches an existing goal's **title** (case-insensitive) → **reopen** (use
     that title). Otherwise it's a **new** goal and my argument is its description.

2. **Detect the git branch:** `git rev-parse --abbrev-ref HEAD 2>/dev/null || true`

3. **Call the server** (passing this session id so it records the main terminal). For a new
   goal, generate a concise title (≤ 50 chars) from the description.
   ```
   CONDUCTOR_TITLE='<title>' CONDUCTOR_BRANCH='<branch or empty>' node -e 'fetch("http://localhost:4000/conductor/goal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:process.env.CONDUCTOR_TITLE,branch:(process.env.CONDUCTOR_BRANCH||"").trim()||null,sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `ERR "Close the current goal first…"` → relay and stop.
   - `OK {...}` → note `kind`, `goalDocPath`, `suggestionsPath`, `branch`, `stage`, `pending`.
     (Refer to the goal by its **title** from here on — don't surface the slug.)

4. **Label this terminal** as the main session:
   `printf '\033]0;🎼 Conductor (main) — <title>\007'`

5. **If `kind: "reopened"`:** check out its branch if safe (branch set, `git rev-parse --verify`
   ok, `git status --porcelain` empty → `git checkout`; else warn + skip); read `goalDocPath`
   and print the plan; if `pending` is non-empty tell me to `/conductor-integrate`.

6. **If `kind: "created"`:** explore/think about what accomplishing the goal needs — prioritize
   what matters for THIS task (not limited to the current repo; skip deep filetree mapping for
   greenfield work). Write the goal doc to `goalDocPath` with exactly these three sections:
   - `## Current state` — how the code relevant to this goal works **today**: the dataflow
     through the relevant files and how the key objects/types interact.
   - `## Desired state` — the desired functionality and what it looks like in code (the
     types/APIs/structure once the goal is met).
   - `## Step-by-step plan` — the ordered steps to get from the current state to the desired state.

   ALSO write `suggestionsPath` as STRICT JSON `[{"title","description"}]` — the subtasks worth
   deeper planning (these drive `/conductor-subtask` and the dashboard). **If `pwd` contains a
   path segment named `launchdarkly`, make the FIRST suggested subtask titled "Add feature
   flag".** Print the plan (by title, no slug); refine afterward by talking to me.
