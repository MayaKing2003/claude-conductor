---
description: Fold saved subtask plans into the open goal's plan (main conductor)
allowed-tools: Read, Write, Edit, Bash(node:*), Bash(curl:*)
---
Pull the subtasks that have been saved for the **open** goal, integrate them into the goal
plan, then acknowledge them so they leave the queue.

1. **Fetch the inbox:**
   ```
   node -e 'fetch("http://localhost:4000/conductor/inbox").then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `OK {...}` → note `goalSlug` and `items` (each `{slug, path}`). If `items` is empty,
     tell me there's nothing to integrate and stop.
   - `ERR` (e.g. no goal open) → relay. `UNREACHABLE` → `/run-conductor`.

2. **Integrate.** For each item, **read its `path`** (`<subtask-slug>.md`) and fold its
   plan into the open goal's `<goalSlug>.md`: merge the subtask's steps and code-level
   ideas into the `## Step-by-step plan`, updating notes/risks. Keep it concrete and
   de-duplicated. (Edit the goal doc.)

3. **Acknowledge** the integrated subtasks so they leave the inbox:
   ```
   CONDUCTOR_SLUGS='<comma-separated subtask slugs>' node -e 'fetch("http://localhost:4000/conductor/inbox/ack",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({slugs:(process.env.CONDUCTOR_SLUGS||"").split(",").filter(Boolean)})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

4. **Print a short summary** of what you integrated.
