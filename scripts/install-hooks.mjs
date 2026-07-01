// Idempotently add Claude Conductor's SessionEnd + PreToolUse hooks to a
// Claude Code settings.json, preserving everything else. Called by
// install-commands.sh:  node install-hooks.mjs <repoRoot> <settingsPath>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const repoRoot = process.argv[2];
const settingsPath = process.argv[3];
const seScript = path.join(repoRoot, "scripts", "hook-session-end.mjs");
const ptScript = path.join(repoRoot, "scripts", "hook-pretooluse.mjs");

mkdirSync(path.dirname(settingsPath), { recursive: true });
let s = {};
try {
  s = JSON.parse(readFileSync(settingsPath, "utf8")) || {};
} catch {
  s = {};
}
s.hooks = s.hooks || {};

function ensure(event, matcher, script) {
  const arr = (s.hooks[event] = s.hooks[event] || []);
  const present = arr.some((e) => (e.hooks || []).some((h) => typeof h.command === "string" && h.command.includes(script)));
  if (present) return false;
  const entry = { hooks: [{ type: "command", command: `node ${script}` }] };
  if (matcher) entry.matcher = matcher;
  arr.push(entry);
  return true;
}

const a = ensure("SessionEnd", null, seScript);
const b = ensure("PreToolUse", "Write|Edit|MultiEdit", ptScript);
if (a || b) {
  writeFileSync(settingsPath, JSON.stringify(s, null, 2) + "\n", "utf8");
  console.log(`hooks: installed conductor hooks in ${settingsPath}`);
} else {
  console.log("hooks: already installed");
}
