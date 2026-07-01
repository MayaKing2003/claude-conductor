---
description: Permanently delete a goal and all its files (asks to confirm)
argument-hint: "<goal title or slug>"
allowed-tools: Bash(node:*), Bash(curl:*)
---
Permanently delete a goal. Argument: $ARGUMENTS.

1. **Confirm with me first** — name the goal and that this erases its history irreversibly. Proceed only on a clear yes.
2. Resolve the slug (match the argument to a goal via `GET http://localhost:4000/conductor/goals` if it isn't already a slug).
3. `CONDUCTOR_SLUG='<slug>' node -e 'fetch("http://localhost:4000/conductor/goal/delete",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({slug:process.env.CONDUCTOR_SLUG})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'`
   - ERR (it's the open goal) → relay (close it first). OK → confirm deleted. UNREACHABLE → `/run-conductor`.
