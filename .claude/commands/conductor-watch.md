---
description: Run web-triggered conductor commands — drain the request queue in THIS terminal
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(git:*), Bash(node:*), Bash(curl:*)
---
You are the **watcher**: the web dashboard queues command requests, and this terminal
fulfills them (the web shows a thinking animation until you post the result). Drain the
queue now, then stop. For continuous watching, run `/loop 15s /conductor-watch`.

Loop until there are no pending requests:

1. **Fetch pending** (oldest first):
   ```
   node -e 'fetch("http://localhost:4000/conductor/requests?status=pending").then(async r=>{const j=await r.json();console.log(JSON.stringify(j.requests||[]))}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```
   - `UNREACHABLE` → tell me to `/run-conductor`. Stop.
   - Empty list → tell me the queue is drained and stop.

2. **Claim the oldest** (skip if claim fails — another watcher took it):
   ```
   CONDUCTOR_ID='<request id>' node -e 'fetch("http://localhost:4000/conductor/request/claim",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:process.env.CONDUCTOR_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"SKIP ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

3. **Do the work** based on the request's `kind` (run in this folder; write docs directly).
   Each mirrors the matching slash command — see it for details. Capture a short OUTPUT:
   - **`goal`** (`args.title`/`args.description`): like `/conductor-goal` — detect the branch,
     `POST /conductor/goal {title, branch, sessionId: $CLAUDE_CODE_SESSION_ID}`; if created,
     write ONLY the premise to `goalDocPath` (`# title` + `> description`) — no sections/
     suggestions (those are their own requests).
   - **`section`** (`args.section` = current|desired|plan): like `/conductor-section` — write/
     replace that `## …` section in the open goal's doc.
   - **`suggest`**: like `/conductor-suggest` — write `suggestionsPath` with only the complex,
     deeper-planning-worthy steps (launchdarkly folder → first = "Add feature flag").
   - **`subtask`** (`args.arg` = N / title / description / empty): like `/conductor-subtask` —
     `POST /conductor/subtask {sessionId: $CLAUDE_CODE_SESSION_ID, arg: <args.arg>, viaWatch: true}`
     (`viaWatch` lets the watcher plan even if it opened the goal); `reopen` → continue the file,
     else write the subtask plan; then `POST /conductor/subtask/close {sessionId}`.
   - **`changes`**: like `/conductor-changes` — write the by-file + by-subtask proposal docs
     (never edit source).
   - **`integrate`**: like `/conductor-integrate` — `GET /conductor/inbox`, fold each into the
     goal doc, `POST /conductor/inbox/ack`.

4. **Post the result** (or an error if the work failed):
   ```
   CONDUCTOR_ID='<id>' CONDUCTOR_OUT='<output, or empty>' CONDUCTOR_ERR='<error, or empty>' node -e 'fetch("http://localhost:4000/conductor/request/result",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:process.env.CONDUCTOR_ID,result:(process.env.CONDUCTOR_OUT||"")||undefined,error:(process.env.CONDUCTOR_ERR||"")||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

5. Go back to step 1. When the queue is empty, report what you fulfilled and stop.
