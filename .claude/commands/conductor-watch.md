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
   Capture a short text summary as OUTPUT:
   - **`goal`** (`args` may have `title` and/or `description`): behave like `/conductor-goal`.
     Detect the git branch; `POST /conductor/goal {title, branch, sessionId: $CLAUDE_CODE_SESSION_ID}`
     (reopen-or-create; if it returns "Close the current goal first" treat that as the request's
     error). If created, explore/think (prioritized, not repo-bound) and write `goalDocPath` with
     three sections — `## Current state` (today's dataflow + how the key types interact),
     `## Desired state` (desired functionality + what it looks like in code), `## Step-by-step
     plan` (current → desired) — plus `suggestionsPath` JSON `[{"title","description"}]`.
     **If `pwd` contains a `launchdarkly` path segment, make the first suggested subtask
     "Add feature flag".** OUTPUT = the plan you wrote.
   - **`subtask`** (`args.arg` = a suggested-subtask title / a description, or empty for the
     first suggestion): behave like `/conductor-subtask` — `POST /conductor/subtask
     {sessionId: $CLAUDE_CODE_SESSION_ID, arg: <args.arg>, viaWatch: true}` (`viaWatch` lets the
     watcher plan even if it opened the goal). If the response has `reopen:true`, read the
     existing `subtaskPath` and continue; otherwise write a step-by-step plan with code-level
     change ideas to `subtaskPath`. Then `POST /conductor/subtask/close {sessionId}` to send it
     back. OUTPUT = the subtask plan.
   - **`integrate`**: behave like `/conductor-integrate` — `GET /conductor/inbox`, read each
     saved subtask file, fold it into the open goal's doc, then `POST /conductor/inbox/ack`.
     OUTPUT = a summary of what you integrated.

4. **Post the result** (or an error if the work failed):
   ```
   CONDUCTOR_ID='<id>' CONDUCTOR_OUT='<output, or empty>' CONDUCTOR_ERR='<error, or empty>' node -e 'fetch("http://localhost:4000/conductor/request/result",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:process.env.CONDUCTOR_ID,result:(process.env.CONDUCTOR_OUT||"")||undefined,error:(process.env.CONDUCTOR_ERR||"")||undefined})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"ERR ")+t)}).catch(e=>console.log("UNREACHABLE "+e.message))'
   ```

5. Go back to step 1. When the queue is empty, report what you fulfilled and stop.
