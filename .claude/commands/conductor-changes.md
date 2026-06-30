---
description: Have the open Conductor goal write its suggested code changes (optionally in-scope only)
argument-hint: "[in-scope]  (optional — restrict the plan to the scope folder)"
allowed-tools: Bash(node:*), Bash(curl:*)
---
Ask the goal currently open in **Claude Conductor** (`http://localhost:4000`) to
write its **suggested code changes** doc, drawing on everything it's explored.

Argument: $ARGUMENTS

1. Decide the mode:
   - If the argument (case-insensitive) contains `in-scope`, `in scope`, `scope`,
     or `only` → **in-scope only**: re-plan an approach confined to the folder the
     conductor was opened in (changes elsewhere in the repo become listed blockers,
     not proposed edits).
   - Otherwise → the **full** changes doc, split into `In scope` and `Out of scope`
     sections (out-of-scope changes are shown for the plan but not applied here).

2. POST to `http://localhost:4000/changes` with `{ inScopeOnly: <true|false> }`:

   ```
   CONDUCTOR_INSCOPE='<true or false>' node -e 'fetch("http://localhost:4000/changes",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({inScopeOnly:process.env.CONDUCTOR_INSCOPE==="true"})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

3. Report the result:
   - On success, tell me whether it was the full or in-scope-only plan, and to view
     the **Suggested code changes** doc in the Conductor web UI (the response also
     includes the changes markdown).
   - `UNREACHABLE` → the server isn't running; tell me to run `/run-conductor`.
   - `ERR` → relay it (common cases: no goal is open, or the conductor's initial
     exploration hasn't finished — wait, then retry).
