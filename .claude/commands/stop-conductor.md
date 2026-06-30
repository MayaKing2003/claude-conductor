---
description: Stop the running Claude Conductor server (:4000)
allowed-tools: Bash
---
Stop the running Claude Conductor server for me.

1. Check what's listening on the server port:
   `lsof -nP -iTCP:4000 -sTCP:LISTEN -t`
   - If it prints nothing, tell me the server isn't running and stop here.

2. Otherwise stop it — kill the process group of the `:4000` listener (takes down the
   `npm run dev` parent and the server together):
   ```bash
   PID=$(lsof -nP -iTCP:4000 -sTCP:LISTEN -t | head -1)
   PGID=$(ps -o pgid= -p "$PID" | tr -d ' ')
   kill -TERM -"$PGID" 2>/dev/null; sleep 1
   kill -KILL -"$PGID" 2>/dev/null || true
   ```

3. Verify nothing is listening on `:4000` anymore and confirm the server is stopped.
