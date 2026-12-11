#!/usr/bin/env node
// Stand-in for `claude` that behaves enough like it for step and flow tests. It reads the
// --settings and --mcp-config files Tandem passes, then:
//   - runs the SessionStart hook, and treats a prompt after `--` as the first message;
//   - reads typed lines from the terminal; each one runs the UserPromptSubmit hook;
//   - for a Tandem step line (/tandem:<skill> ...) calls finish_step through the real MCP
//     server, then runs the Stop hook; a Stop reply {decision:"block", reason} becomes the
//     next prompt, as in Claude Code.
// Env: FAKE_LOG (append one JSON line per prompt), FAKE_DROP_FIRST_ENTER=1 (ignore the
// first Enter, like Claude just after startup), FAKE_OUTCOME (done|blocked), FAKE_OUTPUT,
// FAKE_STEP_MS (time a step takes), FAKE_SKIP_FINISH=1 (never call finish_step).
// A prompt asking for submit_handoff gets one (outcome completed); a rollover request gets
// a save_checkpoint. After each turn the status line runs (FAKE_CONTEXT_FILE or
// FAKE_CONTEXT_PCT sets the context use it reports). The SessionStart brief is logged.
// Scripted work: "DO: EDIT <file> <text>; REPLACE <file> <old> <new>; WAIT <ms>; HANDOFF"
// in a prompt (or in a delegated task's instructions, read with get_task_context at
// kickoff). EDIT appends a line, REPLACE edits text (one word each side); both ask the
// PreToolUse hook first, and if denied, the rest waits until Tandem says it can write again.
// RAW is REPLACE without asking (a shell write). Told its landing conflicts, it merges the
// named branch keeping its own side and hands back again.
import { execFileSync, execSync } from "node:child_process";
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
const mcp = JSON.parse(readFileSync(arg("--mcp-config"), "utf8")).mcpServers.tandem;
const sessionId = arg("--session-id") ?? arg("--resume");
const dashdash = argv.indexOf("--");
const firstPrompt = dashdash === -1 ? undefined : argv[dashdash + 1];

const log = (entry) => {
  if (process.env.FAKE_LOG) {
    const line = JSON.stringify({ task: Number(process.env.TAM_TASK_ID), ...entry });
    appendFileSync(process.env.FAKE_LOG, `${line}\n`);
  }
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

// The status line runs after each turn with a scripted context use: FAKE_CONTEXT_FILE (a
// percent, read each time, so tests can raise it) or FAKE_CONTEXT_PCT.
function statusLine() {
  const command = settings.statusLine?.command;
  if (!command) return;
  const f = process.env.FAKE_CONTEXT_FILE;
  const raw = f && existsSync(f) ? readFileSync(f, "utf8").trim() : process.env.FAKE_CONTEXT_PCT;
  const pct = raw ? Number(raw) : null;
  const out = execSync(command, {
    input: JSON.stringify({
      session_id: sessionId,
      context_window: {
        used_percentage: pct,
        total_input_tokens: pct === null ? 0 : pct * 2000,
        context_window_size: 200000,
      },
    }),
    encoding: "utf8",
  });
  log({ statusLine: out.trim() });
}

// End a turn: the status line updates, then the Stop hook may continue the agent.
async function endTurn(message) {
  statusLine();
  const stop = hook("Stop", { last_assistant_message: message, stop_hook_active: false });
  if (stop?.decision === "block" && stop.reason) await handle(stop.reason, true);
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

let pending = [];
async function work(commands) {
  while (commands.length) {
    const [cmd, ...rest] = commands[0].trim().split(" ");
    if (cmd === "EDIT" || cmd === "REPLACE" || cmd === "RAW") {
      const file = rest[0];
      const [oldText, newText] = cmd === "EDIT" ? ["", ""] : rest.slice(1, 3);
      const out =
        cmd === "RAW"
          ? undefined
          : hook("PreToolUse", {
              tool_name: "Edit",
              tool_input: {
                file_path: `${process.cwd()}/${file}`,
                old_string: oldText,
                new_string: newText,
              },
            });
      if (out?.hookSpecificOutput?.permissionDecision === "deny") {
        log({ denied: file, reason: out.hookSpecificOutput.permissionDecisionReason });
        pending = commands;
        return;
      }
      if (cmd !== "EDIT") {
        const text = readFileSync(file, "utf8");
        if (!text.includes(oldText)) {
          log({ missing: oldText, file });
          commands = commands.slice(1);
          continue;
        }
        writeFileSync(file, text.replace(oldText, newText));
      } else appendFileSync(file, `${rest.slice(1).join(" ")}\n`);
      execFileSync("git", ["add", "-A"]);
      execFileSync("git", [
        "-c",
        "user.email=f@f",
        "-c",
        "user.name=f",
        "commit",
        "-qm",
        `edit ${file}`,
      ]);
      log({ edited: file });
    } else if (cmd === "WAIT") {
      await sleep(Number(rest[0]));
    } else if (cmd === "HANDOFF") {
      await callTool("submit_handoff", { outcome: "completed", summary: "scripted work done" });
      log({ handoff: true });
    }
    commands = commands.slice(1);
  }
  pending = [];
}
const script = (text) => {
  const i = text.indexOf("DO:");
  return i === -1
    ? undefined
    : text
        .slice(i + 3)
        .split(";")
        .filter((c) => c.trim());
};

async function handle(prompt, continued = false) {
  if (!continued) hook("UserPromptSubmit", { prompt }); // not fired for a Stop continuation
  log({ prompt, continued });
  let commands = script(prompt);
  if (!commands && prompt.startsWith("Start on your delegated tandem task")) {
    const r = await callTool("get_task_context", {});
    commands = script(JSON.parse(r.content[0].text).task.instructions ?? "");
  }
  if (!commands && /write again|your turn/.test(prompt) && pending.length) commands = pending;
  const sentBack = /can't land yet[\s\S]*?Merge (\S+) into your branch/.exec(prompt);
  if (sentBack) {
    // resolve by keeping our side of each conflict, then hand back again
    try {
      execFileSync("git", [
        "-c",
        "user.email=f@f",
        "-c",
        "user.name=f",
        "merge",
        "--no-edit",
        "-X",
        "ours",
        sentBack[1],
      ]);
      log({ resolved: sentBack[1] });
      commands = ["HANDOFF"];
    } catch (e) {
      log({ error: `merge failed: ${e}` });
    }
  }
  if (commands) {
    await work(commands);
    await endTurn("worked");
    return;
  }
  const m =
    /^\/tandem:([a-z0-9-]+)\s*(.*)$/.exec(prompt.trim()) ??
    /Tandem skill "([a-z0-9-]+)"[\s\S]*?use: ([\s\S]*?) When it's done/.exec(prompt);
  let message = `ok: ${prompt}`;
  if (/context is nearly full/.test(prompt)) {
    // a rollover: update the task's summary
    await callTool("save_checkpoint", {
      requests: ['"keep the API stable" (replaces earlier: "rename freely")'],
      current: "halfway through the parser rewrite; next: the error cases",
      completed: ["tokenizer (tests pass)"],
      files: ["src/parse.ts: the rewrite"],
    });
    message = "summary saved";
  } else if (/call submit_handoff/.test(prompt) && !m) {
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
  await endTurn(message);
}

// Prompts are handled one at a time, in order.
let queue = Promise.resolve();
const submit = (p) => {
  queue = queue.then(() => handle(p)).catch((e) => log({ error: String(e) }));
};

const started = hook("SessionStart", { source: arg("--resume") ? "resume" : "startup" });
log({
  brief: started?.hookSpecificOutput?.additionalContext ?? null,
  resumed: Boolean(arg("--resume")),
});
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
