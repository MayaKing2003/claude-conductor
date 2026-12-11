// Claude Code hook handlers. Each managed session's hooks run `tandem hook <Event>` with the
// event JSON on stdin and TAM_SESSION_ID / TAM_DB in the environment.
//
// Rules: never block or break the agent. Unmanaged sessions (no TAM_SESSION_ID) are
// ignored; failures are logged and the process still exits 0. Stdout is reserved for
// hook output that Claude Code reads (additionalContext).
//
// "waiting" comes from PermissionRequest, which fires as the permission dialog opens
// (~100ms). The Notification event also reports it, but only after several seconds.
// TAM_HOOK_TRACE=<file> appends "<epoch ms> <event>" per hook, for latency measurements.
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  checkWrite,
  chunkOf,
  type Db,
  endSession,
  findSession,
  findTask,
  flowOnPrompt,
  flowOnStop,
  formatHandoff,
  getTask,
  getTaskContext,
  HOOK_EVENTS,
  noteStepPrompt,
  readSettings,
  recordSessionStatus,
  rolloverOnStop,
  type Session,
  type SessionStatus,
  SUMMARY_GUIDE,
  sendPing,
  setClaudeSessionId,
  setTranscriptPath,
  snapshotOnEnd,
  takeDriftNudge,
  takeUndeliveredHandoffs,
  toTamError,
  wakeOnStop,
  writeTarget,
} from "../core";

export type HookEvent = (typeof HOOK_EVENTS)[number];

/** The subset of Claude Code's hook input we use. */
export interface HookInput {
  session_id?: string;
  hook_event_name?: string;
  source?: string; // SessionStart: startup | resume | clear | compact
  reason?: string; // SessionEnd
  notification_type?: string; // Notification: permission_prompt | idle_prompt | ...
  message?: string; // Notification
  [key: string]: unknown;
}

export interface HookOutput {
  hookSpecificOutput?: {
    hookEventName: HookEvent;
    additionalContext?: string;
    /** PreToolUse: "deny" blocks the tool call; the reason is shown to the agent. */
    permissionDecision?: "deny";
    permissionDecisionReason?: string;
  };
  /** Stop: "block" keeps the agent working, with `reason` as its next instruction. */
  decision?: "block";
  reason?: string;
  /** PreCompact: plain text Claude Code uses as instructions for the compaction summary. */
  text?: string;
}

/**
 * Supplies extra context for SessionStart / UserPromptSubmit (the task brief, child
 * handoffs). Registered by later features; each returns text or nothing.
 */
export type ContextProvider = (
  db: Db,
  session: Session,
  event: HookEvent,
  input: HookInput,
) => string | undefined;
const contextProviders: ContextProvider[] = [];
export function registerContextProvider(p: ContextProvider): void {
  contextProviders.push(p);
}

/**
 * SessionStart (startup, resume, /clear, compaction): give the agent its task brief —
 * instructions plus the latest checkpoint — so it can continue without re-explanation.
 */
export const briefProvider: ContextProvider = (db, session, event) => {
  if (event !== "SessionStart") return undefined;
  const { brief } = getTaskContext(db, session.taskId);
  return [
    "[tandem] Saved context for the task this session is working on:",
    "",
    brief,
    "",
    readSettings().history
      ? "Continue from the next steps above unless the user says otherwise. Save a checkpoint (save_checkpoint) after meaningful progress and before stopping."
      : "Continue from the next steps above unless the user says otherwise. Tandem asks for a checkpoint when it needs one.",
  ].join("\n");
};
registerContextProvider(briefProvider);

/**
 * UserPromptSubmit: deliver results from delegated child tasks, each exactly once. Never
 * inserted mid-turn — only alongside the user's next prompt.
 */
export const handoffProvider: ContextProvider = (db, session, event) => {
  if (event !== "UserPromptSubmit") return undefined;
  const handoffs = takeUndeliveredHandoffs(db, session.taskId);
  if (handoffs.length === 0) return undefined;
  const lines = handoffs.map((h) => formatHandoff(h, findTask(db, h.childTaskId)?.title));
  const branches = [...new Set(handoffs.map((h) => h.gitBranch).filter(Boolean))];
  return [
    `[tandem] ${handoffs.length === 1 ? "A delegated child task has" : `${handoffs.length} delegated child tasks have`} reported back:`,
    ...lines,
    branches.length
      ? `Their work is on ${branches.map((b) => `\`${b}\``).join(", ")}, not merged. Review it, and merge only if the user agrees.`
      : "",
    "Take these results into account in your reply.",
  ]
    .filter(Boolean)
    .join("\n");
};
registerContextProvider(handoffProvider);

/**
 * UserPromptSubmit: if the task's record has fallen behind the code (several commits, or
 * an old checkpoint with unsaved work), ask the agent to checkpoint. Throttled per session.
 * Best effort: git trouble never blocks the prompt.
 */
export const driftProvider: ContextProvider = (db, session, event) => {
  if (event !== "UserPromptSubmit" || !readSettings().history) return undefined;
  try {
    return takeDriftNudge(db, session);
  } catch {
    return undefined;
  }
};
registerContextProvider(driftProvider);

/** Session status implied by a Notification. */
export function notificationStatus(input: HookInput): SessionStatus | undefined {
  const type = input.notification_type ?? "";
  const msg = (input.message ?? "").toLowerCase();
  if (type === "permission_prompt" || type === "elicitation_dialog") return "waiting";
  if (type === "idle_prompt") return "idle";
  if (type) return undefined; // e.g. auth_success: no status change
  if (msg.includes("permission")) return "waiting";
  if (msg.includes("waiting for your input")) return "idle";
  return "waiting";
}

function statusFor(event: HookEvent, input: HookInput): SessionStatus | undefined {
  switch (event) {
    case "SessionStart":
    case "Stop":
      return "idle"; // ready for the user's next prompt
    case "UserPromptSubmit":
    case "PreToolUse":
    case "PostToolUse":
      return "working";
    case "PermissionRequest": // fires when the permission dialog opens
      return "waiting";
    case "Notification":
      return notificationStatus(input);
    case "SessionEnd":
      return "stopped";
    case "PreCompact":
      return undefined;
  }
}

/** Apply one hook event. Returns output for Claude Code, if any. */
export function handleHook(
  db: Db,
  sessionId: string,
  event: HookEvent,
  input: HookInput,
): HookOutput | undefined {
  if (process.env.TAM_HOOK_TRACE) {
    appendFileSync(
      process.env.TAM_HOOK_TRACE,
      `${Date.now()} ${event} ${input.notification_type ?? ""}\n`,
    );
  }
  const session = findSession(db, sessionId);
  if (!session || session.status === "stopped") return undefined; // stale or unknown launch

  if (event === "SessionStart" || event === "UserPromptSubmit") {
    if (input.session_id) setClaudeSessionId(db, session.id, input.session_id);
    if (typeof input.transcript_path === "string") {
      setTranscriptPath(db, session.id, input.transcript_path);
    }
  }
  if (event === "SessionEnd") {
    try {
      snapshotOnEnd(db, session.id); // unsaved work becomes an automatic checkpoint
    } catch {
      // never let this stop the session from being recorded as ended
    }
    endSession(db, session.id, input.reason ? `session end: ${input.reason}` : "session end");
    return undefined;
  }
  const status = statusFor(event, input);
  if (status) recordSessionStatus(db, session.id, status);
  if (event === "UserPromptSubmit" && typeof input.prompt === "string") {
    try {
      const step = noteStepPrompt(db, session.taskId, session.id, input.prompt); // /tandem:<skill>
      flowOnPrompt(db, session.taskId, step, input.prompt); // anything else the user types pauses a flow
    } catch (err) {
      logHookError(process.env.TAM_DB, event, err);
    }
  }
  if (event === "PreToolUse") {
    // writes: subtasks take turns per chunk of a file; a parent waits for its subtasks' work to land
    const path = writeTarget(
      typeof input.tool_name === "string" ? input.tool_name : undefined,
      input.tool_input,
      session.cwd,
    );
    if (path) {
      const tool = input.tool_name as string;
      let text: string | undefined;
      try {
        text = readFileSync(resolve(session.cwd, path), "utf8");
      } catch {
        text = undefined; // a new file
      }
      // null: the edit's text isn't in the file, so it fails by itself and needs no lease
      const chunk = chunkOf(tool, input.tool_input, text);
      const d = chunk === null ? undefined : checkWrite(db, session.taskId, path, chunk);
      if (d && !d.allow) {
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: d.reason,
          },
        };
      }
    }
  }
  if (event === "PreCompact") return { text: SUMMARY_GUIDE };
  if (event === "Stop") {
    try {
      // a rollover goes first: the summary is written before a flow's next step starts,
      // and that step starts in the fresh session
      const roll = rolloverOnStop(db, session);
      if (roll === "rolling") return undefined;
      const next = roll ?? flowOnStop(db, session) ?? wakeOnStop(db, session.taskId);
      if (next) {
        recordSessionStatus(db, session.id, "working");
        return { decision: "block", reason: next };
      }
    } catch (err) {
      logHookError(process.env.TAM_DB, event, err);
    }
  }
  if (status === "waiting" && session.status !== "waiting") {
    try {
      const task = getTask(db, session.taskId);
      const why = input.tool_name
        ? `wants permission to use ${input.tool_name}`
        : "is waiting for you";
      sendPing(db, {
        kind: "needs-you",
        taskId: task.id,
        title: task.title,
        message: `The agent ${why}.`,
      });
    } catch {
      // a ping is never worth breaking the agent
    }
  }

  if (event === "SessionStart" || event === "UserPromptSubmit") {
    const parts = contextProviders
      .map((p) => p(db, session, event, input))
      .filter((s): s is string => Boolean(s));
    if (parts.length) {
      return {
        hookSpecificOutput: { hookEventName: event, additionalContext: parts.join("\n\n") },
      };
    }
  }
  return undefined;
}

export function isHookEvent(s: string): s is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(s);
}

/** Append a line to hooks.log next to the DB. Never throws. */
export function logHookError(dbPath: string | undefined, event: string, err: unknown): void {
  try {
    const e = toTamError(err);
    const line = `${new Date().toISOString()} ${event} ${process.env.TAM_SESSION_ID ?? "-"} [${e.code}] ${e.message}\n`;
    const file = dbPath ? join(dirname(dbPath), "hooks.log") : undefined;
    if (file) appendFileSync(file, line);
    else process.stderr.write(line);
  } catch {
    // nothing else we can do
  }
}
