---
description: Stop the running Claude Conductor app (server :4000 + web UI)
allowed-tools: Bash
---
Stop the running Claude Conductor app for me.

1. Check what's listening on the server port:
   `lsof -nP -iTCP:4000 -sTCP:LISTEN -t`
   - If it prints nothing, tell me the conductor isn't running and stop here.

2. Otherwise stop the whole app — the server, the Vite web server, and the
   `npm run dev` / concurrently parent that launched them. Killing the process
   group of the :4000 listener takes them all down together:

   ```bash
   PID=$(lsof -nP -iTCP:4000 -sTCP:LISTEN -t | head -1)
   PGID=$(ps -o pgid= -p "$PID" | tr -d ' ')
   kill -TERM -"$PGID" 2>/dev/null; sleep 1
   kill -KILL -"$PGID" 2>/dev/null || true
   ```

   If a Vite dev server is still listening on :5173 or :5174 afterward, stop it the
   same way (kill its process group).

3. Verify nothing is listening on :4000 anymore
   (`lsof -nP -iTCP:4000 -sTCP:LISTEN -t` prints nothing) and confirm to me that the
   conductor is stopped.
