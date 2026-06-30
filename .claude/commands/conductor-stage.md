---
description: Advance or step back a Claude Conductor goal's stage (Plan→Write→Test→Deploy)
argument-hint: "advance | back  [goal-slug]  (slug defaults to the open goal)"
allowed-tools: Bash(node:*), Bash(curl:*)
---
Move a goal through the **Claude Conductor** stages (`http://localhost:4000`):
**Plan → Write → Test → Deploy**, one step at a time (back steps to the previous
stage). Only one goal may be past Plan at a time.

Argument: $ARGUMENTS

1. Parse the argument:
   - Direction: `back` if it contains "back" (or "prev"/"previous"), otherwise
     `advance`.
   - Goal slug: any remaining token. If none is given, target the **currently open
     goal** — first GET `http://localhost:4000/goals` and use the goal whose stage is
     past Plan, or ask me which slug if it's ambiguous.

2. POST to `http://localhost:4000/stage` with `{ slug, dir }`:

   ```
   CONDUCTOR_SLUG='<slug>' CONDUCTOR_DIR='<advance|back>' node -e 'fetch("http://localhost:4000/stage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({slug:process.env.CONDUCTOR_SLUG,dir:process.env.CONDUCTOR_DIR})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

3. Report the result:
   - On success, tell me the goal's new stage (and to watch the badge in the UI).
   - `UNREACHABLE` → the server isn't running; tell me to run `/run-conductor`.
   - `ERR` → relay it (common cases: already at the first/last stage, or another goal
     is in Write/Test/Deploy and must be moved back to Plan first).
