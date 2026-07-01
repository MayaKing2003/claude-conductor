// Claude Code PreToolUse hook for Write|Edit|MultiEdit. Blocks a conductor session
// from editing code while its goal is in the Plan stage; always allows writes to the
// goal/subtask docs; fails open (allows) for non-conductor sessions or if the server
// is down — so it never interferes with normal coding. Installed into
// ~/.claude/settings.json by scripts/install-commands.sh.
import path from "node:path";

let data = "";
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", async () => {
  let allow = true;
  let reason = "";
  try {
    const j = JSON.parse(data || "{}");
    const fp = j.tool_input?.file_path || j.tool_input?.filePath || "";
    const cwd = j.cwd || process.cwd();
    const sessionId = j.session_id || "";
    const abs = fp ? path.resolve(cwd, fp) : "";
    const docsMarker = `${path.sep}claude-conductor${path.sep}goal-history${path.sep}`;
    if (abs.includes(docsMarker)) {
      allow = true; // goal/subtask docs are always writable
    } else {
      const r = await fetch("http://localhost:4000/conductor/can-write?sessionId=" + encodeURIComponent(sessionId))
        .then((x) => x.json())
        .catch(() => ({ allow: true })); // server down → fail open
      allow = r.allow !== false;
      if (!allow) reason = "Conductor: this goal is in the Plan stage — advance it to Write before editing code.";
    }
  } catch {
    allow = true;
  }
  if (!allow) {
    process.stderr.write(reason + "\n");
    process.exit(2); // exit 2 blocks the tool call (PreToolUse)
  }
  process.exit(0);
});
