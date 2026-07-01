// Claude Code SessionEnd hook. Reads the event JSON on stdin and tells the
// conductor server the session ended, so it saves/queues that session's subtask.
// Fire-and-forget; never blocks. Installed into ~/.claude/settings.json by
// scripts/install-commands.sh.
let data = "";
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", async () => {
  try {
    const sessionId = JSON.parse(data || "{}").session_id;
    if (sessionId) {
      await fetch("http://localhost:4000/conductor/session-end", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId }),
      }).catch(() => {});
    }
  } catch {
    /* ignore */
  }
  process.exit(0);
});
