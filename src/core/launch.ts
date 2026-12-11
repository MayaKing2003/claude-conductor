// Launching an agent session for a task.
//
// Every launch is configured on the command line, so nothing is installed globally:
//   claude --session-id <id>            (or --resume <id>)  — we know the id up front
//          --settings <file>             hooks that report status back via `tandem hook`
//          --mcp-config <file>           the tam MCP server (agent-facing tools)
//          --plugin-dir <dir>            Tandem's skills, typed as /tandem:<skill>
//          --allowedTools mcp__tandem     so those tools never prompt
//          --append-system-prompt <...>  tells the agent which task it's on
// The agent's environment carries TAM_TASK_ID / TAM_SESSION_ID / TAM_DB, which hooks and
// the MCP server (child processes of the agent) inherit.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_COMMAND, otherAgentLaunch } from "./agents";
import { getTaskContext } from "./brief";
import { readSettings } from "./config";
import type { Db } from "./db";
import { TamError } from "./errors";
import { VERSION } from "./index";
import { endSession, recordSessionStatus, setSessionPane, startSession } from "./sessions";
import { buildPlugin } from "./skills";
import { getTask } from "./tasks";
import {
  ensureSession,
  killPane,
  newHiddenPane,
  setPaneRole,
  shQuote,
  workspaceName,
} from "./tmux";
import type { Session, Task } from "./types";
import { excludeTamDir } from "./worktree";

/** Absolute path to the `tandem` entry point, for hook and MCP commands. */
export const TAM_BIN = fileURLToPath(new URL("../../bin/tam.mjs", import.meta.url));
const tamCommand = (...args: string[]) =>
  [process.execPath, TAM_BIN, ...args].map(shQuote).join(" ");

/** Hook events we subscribe to; each runs `tandem hook <Event>`. */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Notification",
  "Stop",
  "SessionEnd",
  "PreCompact",
] as const;

/** Root of the main checkout (not a linked worktree), so all worktrees share one workspace. */
export function mainRepoRoot(cwd: string): string {
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
    return dirname(common);
  } catch {
    throw new TamError("NOT_A_REPO", `not inside a git repository: ${cwd}`);
  }
}

/** Where a launch's hook settings and MCP config live: `<db dir>/launch/<session id>`. */
export function launchConfigDir(dbPath: string, sessionId: string): string {
  return join(dirname(dbPath), "launch", sessionId);
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Delete a session's launch config (it's only needed while the agent runs). */
export function removeLaunchConfig(dbPath: string, sessionId: string): void {
  if (!SESSION_ID.test(sessionId)) return; // never build a path from anything else
  rmSync(launchConfigDir(dbPath, sessionId), { recursive: true, force: true });
}

/**
 * Delete launch configs whose session has ended or no longer exists. Returns how many.
 * Live sessions keep theirs: Claude Code reads them on resume and /clear.
 */
export function pruneLaunchConfigs(db: Db, dbPath: string): number {
  const dir = join(dirname(dbPath), "launch");
  if (!existsSync(dir)) return 0;
  const live = new Set(
    (db.prepare("SELECT id FROM sessions WHERE status <> 'stopped'").all() as { id: string }[]).map(
      (r) => r.id,
    ),
  );
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (SESSION_ID.test(name) && !live.has(name)) {
      removeLaunchConfig(dbPath, name);
      removed++;
    }
  }
  return removed;
}

/**
 * Settings the agent's hooks and MCP server must share with Tandem: which tmux server
 * (a landing started from an agent's tools kills and types into panes) and whether
 * finished subtasks land by themselves. MCP servers get only the env in their config.
 */
const PASS_THROUGH = ["TAM_TMUX_SOCKET", "TAM_TMUX_BIN", "TAM_AUTO_LAND", "TAM_CONFIG_DIR"];
function passThroughEnv(): Record<string, string> {
  return Object.fromEntries(
    PASS_THROUGH.flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : [])),
  );
}

/**
 * Hooks for every event, and a status line that reports context use (for rollover) and
 * then shows the person's own status line.
 */
export function hookSettings(): object {
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    hooks[event] = [{ hooks: [{ type: "command", command: tamCommand("hook", event) }] }];
  }
  return { hooks, statusLine: { type: "command", command: tamCommand("statusline") } };
}

export function mcpConfig(env: Record<string, string>): object {
  return {
    mcpServers: {
      tandem: { type: "stdio", command: process.execPath, args: [TAM_BIN, "mcp"], env },
    },
  };
}

export function systemPrompt(task: Task): string {
  return [
    `You are working on tandem task #${task.id}: "${task.title}".`,
    "Tandem keeps this task's saved context across sessions. Use the tandem MCP tools:",
    "get_task_context to recover instructions and progress,",
    readSettings().history
      ? "save_checkpoint to record progress before stopping,"
      : "save_checkpoint when Tandem asks for one,",
    "and delegate_task to hand a well-scoped subtask to a child agent.",
  ].join(" ");
}

export interface LaunchOptions {
  dbPath: string;
  /** Repository root; the tmux workspace is keyed by it. */
  root: string;
  /** Resume this Claude session id instead of starting a fresh one. */
  resumeClaudeSessionId?: string;
  /** Override the agent command (tests use a fake agent). Defaults to TAM_AGENT_CMD or "claude". */
  agentCommand?: string;
  /** First user message, so the agent starts working without waiting for input. */
  initialPrompt?: string;
}

export interface LaunchResult {
  session: Session;
  tmuxSession: string;
  paneId: string;
  configDir: string;
}

/**
 * Start an agent for a task in a new hidden tmux window. The session row is reserved
 * first; if creating the pane fails, the row is marked stopped with the reason.
 */
export function launchSession(db: Db, taskId: number, opts: LaunchOptions): LaunchResult {
  const task = getTask(db, taskId);
  const cwd = task.worktreePath ?? opts.root;
  const isClaude = task.agent === "claude";
  const session = startSession(db, {
    taskId,
    cwd,
    agent: task.agent,
    claudeSessionId: isClaude ? opts.resumeClaudeSessionId : undefined,
  });

  let paneId: string | undefined;
  try {
    // skills write reports under .tam/runs/ in whatever checkout the agent works in
    excludeTamDir(opts.root);
    const env = {
      TAM_DB: opts.dbPath,
      TAM_TASK_ID: String(task.id),
      TAM_SESSION_ID: session.id,
      ...passThroughEnv(),
    };
    const configDir = launchConfigDir(opts.dbPath, session.id);
    mkdirSync(configDir, { recursive: true });
    const settingsPath = join(configDir, "settings.json");
    const mcpPath = join(configDir, "mcp.json");
    writeFileSync(settingsPath, JSON.stringify(hookSettings(), null, 2));
    writeFileSync(mcpPath, JSON.stringify(mcpConfig(env), null, 2));

    const agent = opts.agentCommand ?? process.env.TAM_AGENT_CMD ?? AGENT_COMMAND[task.agent];
    const other =
      task.agent === "claude"
        ? undefined
        : otherAgentLaunch(task.agent, {
            task,
            brief: getTaskContext(db, task.id).brief,
            initialPrompt: opts.initialPrompt,
            env,
            mcp: { command: process.execPath, args: [TAM_BIN, "mcp"] },
          });
    const claudeArgs = [
      opts.resumeClaudeSessionId ? "--resume" : "--session-id",
      session.claudeSessionId,
      "--settings",
      settingsPath,
      "--mcp-config",
      mcpPath,
      "--plugin-dir",
      buildPlugin(opts.dbPath, VERSION),
      "--allowedTools",
      "mcp__tandem",
      "--append-system-prompt",
      systemPrompt(task),
      "-n",
      `tandem #${task.id} ${task.title}`,
      ...(opts.initialPrompt ? ["--", opts.initialPrompt] : []),
    ];
    const agentArgs = other ? other.args : claudeArgs;
    // After the agent exits (however it exits), record it so the sidebar never shows a
    // dead session as live. SessionEnd usually got there first; this is then a no-op.
    const command = [
      `${agent} ${agentArgs.map(shQuote).join(" ")}`,
      `${tamCommand("session", "exited", session.id)} "$?"`,
    ].join("; ");

    const tmuxSession = workspaceName(opts.root);
    ensureSession(tmuxSession, opts.root);
    paneId = newHiddenPane({
      session: tmuxSession,
      windowName: `a${task.id}`,
      cwd,
      command,
      env,
    });
    setPaneRole(paneId, "agent", session.id);
    setSessionPane(db, session.id, paneId);
    // without hooks nothing reports status; it's working from the first message on
    const status = other && !other.hooks ? "working" : session.status;
    if (status !== session.status) recordSessionStatus(db, session.id, status);
    return { session: { ...session, tmuxPane: paneId, status }, tmuxSession, paneId, configDir };
  } catch (err) {
    endSession(db, session.id, `launch failed: ${err instanceof Error ? err.message : err}`);
    if (paneId) {
      try {
        killPane(paneId); // the agent started but the session can't track it: don't leave it
      } catch {
        // already gone
      }
    }
    throw err;
  }
}
