---
description: Stop the running Claude Conductor app (server :4000 + web dashboard)
allowed-tools: Bash
---
Stop the running Claude Conductor app for me (server + Vite dashboard).

1. **Save + close first** (same as `/conductor-close`): finalize this terminal's subtask if
   it owns one, else the open goal.
   `node -e 'fetch("http://localhost:4000/conductor/close",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId:process.env.CLAUDE_CODE_SESSION_ID})}).then(async r=>{const t=await r.text();console.log((r.ok?"OK ":"noop ")+t)}).catch(()=>console.log("noop (server down)"))'`
   If it returns a `goal`/`subtask` doc path, ensure that doc is finalized before stopping.

2. Check what's listening on the server port:
   `lsof -nP -iTCP:4000 -sTCP:LISTEN -t`
   - If it prints nothing, tell me the app isn't running and stop here.

3. Otherwise stop it — kill the process group of the `:4000` listener (takes down the
   `npm run dev` / concurrently parent, the server, and the Vite dev server together):
   ```bash
   PID=$(lsof -nP -iTCP:4000 -sTCP:LISTEN -t | head -1)
   PGID=$(ps -o pgid= -p "$PID" | tr -d ' ')
   kill -TERM -"$PGID" 2>/dev/null; sleep 1
   kill -KILL -"$PGID" 2>/dev/null || true
   ```
   If a Vite dev server is still listening on :5173 or :5174 afterward, stop it the same
   way (kill its process group).

4. Verify nothing is listening on `:4000` anymore and confirm the app is stopped.
