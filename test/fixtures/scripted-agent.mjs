#!/usr/bin/env node
// Stand-in for `claude` that behaves enough like it for step and flow tests. It reads the
// --settings and --mcp-config files Baton passes, then:
//   - runs the SessionStart hook, and treats a prompt after `--` as the first message;
//   - reads typed lines from the terminal; each one runs the UserPromptSubmit hook;
//   - for a Baton step line (/baton:<skill> ...) calls finish_step through the real MCP
//     server, then runs the Stop hook; a Stop reply {decision:"block", reason} becomes the
//     next prompt, as in Claude Code.
// Env: FAKE_LOG (append one JSON line per prompt), FAKE_DROP_FIRST_ENTER=1 (ignore the
// first Enter, like Claude just after startup), FAKE_OUTCOME (done|blocked), FAKE_OUTPUT,
// FAKE_STEP_MS (time a step takes), FAKE_SKIP_FINISH=1 (never call finish_step).
// A prompt asking for submit_handoff gets one (outcome completed).
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const settings = JSON.parse(readFileSync(arg("--settings"), "utf8"));
const mcp = JSON.parse(readFileSync(arg("--mcp-config"), "utf8")).mcpServers.baton;
const sessionId = arg("--session-id") ?? arg("--resume");
const dashdash = argv.indexOf("--");
const firstPrompt = dashdash === -1 ? undefined : argv[dashdash + 1];

const log = (entry) => {
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`);
};

function hook(event, input) {
  const command = settings.hooks?.[event]?.[0]?.hooks?.[0]?.command;
  if (!command) return undefined;
  const out = execSync(command, {
    input: JSON.stringify({ session_id: sessionId, hook_event_name: event, ...input }),
    encoding: "utf8",
  });
  try {
    return out.trim() ? JSON.parse(out) : undefined;
  } catch {
    return undefined;
  }
}

let client;
async function callTool(name, args) {
  if (!client) {
    client = new Client({ name: "scripted-agent", version: "0" });
    await client.connect(
      new StdioClientTransport({ command: mcp.command, args: mcp.args, env: mcp.env }),
    );
  }
  return client.callTool({ name, arguments: args });
}

// FAKE_WRITE_OUTPUTS=1: each step writes out-<skill>.md and reports it
const output = (skill) => {
  if (!process.env.FAKE_WRITE_OUTPUTS) return process.env.FAKE_OUTPUT;
  writeFileSync(`out-${skill}.md`, `${skill}\n`);
  return `out-${skill}.md`;
};
// FAKE_OUTCOME_FILE: read the outcome from this file at each step (tests change it mid-run)
const outcome = () => {
  const f = process.env.FAKE_OUTCOME_FILE;
  if (f && existsSync(f)) return readFileSync(f, "utf8").trim();
  return process.env.FAKE_OUTCOME ?? "done";
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function handle(prompt, continued = false) {
  if (!continued) hook("UserPromptSubmit", { prompt }); // not fired for a Stop continuation
  log({ prompt, continued });
  const m =
    /^\/baton:([a-z0-9-]+)\s*(.*)$/.exec(prompt.trim()) ??
    /Baton skill "([a-z0-9-]+)"[\s\S]*?use: ([\s\S]*?) When it's done/.exec(prompt);
  let message = `ok: ${prompt}`;
  if (/call submit_handoff/.test(prompt) && !m) {
    await callTool("submit_handoff", { outcome: "completed", summary: "fake flow finished" });
    message = "handed off";
  } else if (m) {
    await sleep(Number(process.env.FAKE_STEP_MS ?? 0));
    if (!process.env.FAKE_SKIP_FINISH) {
      await callTool("finish_step", {
        skill: m[1],
        summary: `fake ran ${m[1]}${m[2] ? ` on ${m[2]}` : ""}`,
        outcome: outcome(),
        ...(output(m[1]) ? { output: output(m[1]) } : {}),
      });
    }
    message = `finished ${m[1]}`;
  }
  const stop = hook("Stop", { last_assistant_message: message, stop_hook_active: false });
  if (stop?.decision === "block" && stop.reason) await handle(stop.reason, true);
}

// Prompts are handled one at a time, in order.
let queue = Promise.resolve();
const submit = (p) => {
  queue = queue.then(() => handle(p)).catch((e) => log({ error: String(e) }));
};

hook("SessionStart", { source: arg("--resume") ? "resume" : "startup" });
if (firstPrompt) submit(firstPrompt);

let dropped = process.env.FAKE_DROP_FIRST_ENTER ? null : undefined;
createInterface({ input: process.stdin }).on("line", (line) => {
  if (dropped === null && line) {
    dropped = line; // the text stays in the input box until Enter is pressed again
    return;
  }
  if (!line && dropped) {
    const text = dropped;
    dropped = undefined;
    submit(text);
    return;
  }
  if (line) submit(line);
});
setInterval(() => {}, 1 << 30);
