---
description: Create + open a Claude Conductor goal and plan it in THIS Claude Code session
argument-hint: "<goal description>"
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
You are the **conductor** for a new goal. The Conductor server (`http://localhost:4000`)
is just a coordination + state store — *you* do the exploring, thinking, and planning here.

Goal description: $ARGUMENTS

1. **Pick a concise title** (≤ 50 chars) from the description.

2. **Detect the git branch** (empty if this folder isn't a git repo):
   `git rev-parse --abbrev-ref HEAD 2>/dev/null || true`

3. **Create + open the goal** on the server (records the branch, makes the goal folder):
   ```
   CONDUCTOR_TITLE='<title>' CONDUCTOR_BRANCH='<branch or empty>' node -e 'fetch("http://localhost:4000/conductor/goal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:process.env.CONDUCTOR_TITLE,branch:(process.env.CONDUCTOR_BRANCH||"").trim()||null})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → server not running; tell me to `/run-conductor`. Stop.
   - `ERR` → relay it (e.g. duplicate title — pick another). Stop.
   - `OK {...}` → note `slug`, `goalDocPath`, `suggestionsPath` from the JSON.

4. **Explore & think about what accomplishing the goal needs.** Prioritize what actually
   matters for THIS task — you are **not** limited to the current repo, and you don't need
   to exhaustively map the filetree (e.g. for a brand-new project, skip deep exploration of
   the folder you're in). Use Read/Grep/Glob and your own knowledge as useful.

5. **Write the goal doc** to `goalDocPath` (the `<slug>.md`) with exactly these sections:
   - `## Summary` — a short outline of the plan.
   - `## Step-by-step plan` — ordered, concrete steps to accomplish the goal.
   - `## Suggested subtasks` — the pieces that need deeper thinking/planning, plus the
     major sections of the work (each a short title + one line).
   Also write `suggestionsPath` (`suggestions.json`) as STRICT JSON: an array of
   `{"title","description"}` mirroring the suggested subtasks (no prose, no code fences).

6. **Print** the Summary, Step-by-step plan, and Suggested subtasks for me. After that I'll
   refine the plan by talking to you normally — just keep `<slug>.md` updated as we go.
