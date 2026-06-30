---
description: Switch the open Conductor goal (saves current plan first, checks out its git branch)
argument-hint: "<goal-slug or title>"
allowed-tools: Read, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
Switch the conductor to another goal. One goal is open at a time.

Target (slug or title): $ARGUMENTS

1. **Save the current goal first.** If we've been editing the open goal's plan, make sure
   its `<slug>.md` on disk reflects the latest plan before switching (write it).

2. **Resolve the target slug.** If the argument isn't an exact slug, fetch the list
   (`GET http://localhost:4000/conductor/goals`) and match it to a slug/title.

3. **Switch** on the server:
   ```
   CONDUCTOR_SLUG='<slug>' node -e 'fetch("http://localhost:4000/conductor/open",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({slug:process.env.CONDUCTOR_SLUG})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   From `OK {...}` note `branch`, `goalDocPath`, `pending` (saved subtasks awaiting
   integration), `parked` (subtask terminals still open on the previous goal).

4. **Check out the goal's branch** — only if safe:
   - If `branch` is set, `git rev-parse --verify "$branch"` succeeds, AND
     `git status --porcelain` is empty (clean tree) → `git checkout "$branch"`.
   - Otherwise do NOT checkout — warn me (dirty tree, or missing branch) and continue.

5. **Read `goalDocPath` and print the plan.** Then:
   - If `pending` is non-empty, tell me to run `/conductor-integrate`.
   - If `parked` is non-empty, warn that those subtask terminals are still open on the
     previous goal and should be saved/closed there (I can't stop them from here).
