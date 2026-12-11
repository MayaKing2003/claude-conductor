// Bringing a task's agent into view in the workspace.
import { readSettings } from "./config";
import type { Db } from "./db";
import { TamError } from "./errors";
import { flowKickoff, undoKickoff } from "./flows";
import { launchSession } from "./launch";
import {
  endSession,
  findResumableConversation,
  findSession,
  getActiveSession,
  listSessions,
} from "./sessions";
import { skillPrompt } from "./skills";
import {
  checkSkill,
  getStep,
  recordStep,
  type SendStepOptions,
  type SendStepResult,
  sendStep,
  waitForRunning,
} from "./steps";
import { getTask } from "./tasks";
import { killPane, livePaneIds, tmuxServerRunning } from "./tmux";
import type { Session } from "./types";
import { ensureWorkspace, showPane } from "./workspace";

export interface SwitchOptions {
  root: string;
  dbPath: string;
  /**
   * If the task has no live session: "resume" continues its previous conversation when one
   * exists (else starts fresh), "new" always starts fresh. Omitted: fail instead.
   */
  start?: StartMode;
}

export type StartMode = "resume" | "new";

export interface OpenResult {
  session: Session;
  /** True if a session was launched, false if an existing one was shown. */
  launched: boolean;
  /** True if the launch continued a previous conversation. */
  resumed: boolean;
}

/** Launch a session for a task: continue its last conversation (resume) or start fresh. */
export function startTask(
  db: Db,
  taskId: number,
  opts: { root: string; dbPath: string; mode: StartMode; initialPrompt?: string },
): { session: Session; resumed: boolean } {
  // only Claude Code conversations can be continued; other agents start from the brief, and
  // so does everyone with history off
  const previous =
    opts.mode === "resume" && getTask(db, taskId).agent === "claude" && readSettings().history
      ? findResumableConversation(db, taskId)
      : undefined;
  // a flow queued for the task (e.g. its first launch failed) starts with this agent
  const initialPrompt =
    opts.initialPrompt ?? (flowKickoff(db, getTask(db, taskId), "") || undefined);
  let session: Session;
  try {
    ({ session } = launchSession(db, taskId, {
      root: opts.root,
      dbPath: opts.dbPath,
      resumeClaudeSessionId: previous,
      initialPrompt,
    }));
  } catch (err) {
    if (initialPrompt && !opts.initialPrompt) undoKickoff(db, taskId);
    throw err;
  }
  return { session, resumed: previous !== undefined };
}

/** The task's live session, if its pane still exists (a session whose pane is gone is ended). */
export function liveSession(db: Db, taskId: number): Session | undefined {
  const session = getActiveSession(db, taskId);
  if (session && (!session.tmuxPane || !livePaneIds().has(session.tmuxPane))) {
    endSession(db, session.id, "pane gone");
    return undefined;
  }
  return session;
}

export interface RunStepResult extends SendStepResult {
  /** True if an agent was started with the step as its first prompt. */
  launched: boolean;
  resumed: boolean;
}

/**
 * Step mode: run one skill on a task. Types the step into the task's live agent, or starts
 * the agent (continuing its last conversation) with the step as its first prompt.
 */
export function runStep(
  db: Db,
  taskId: number,
  skill: string,
  input: string,
  opts: { root: string; dbPath: string } & SendStepOptions,
): RunStepResult {
  const task = getTask(db, taskId);
  if (liveSession(db, task.id)) {
    return { ...sendStep(db, task.id, skill, input, opts), launched: false, resumed: false };
  }
  checkSkill(skill);
  const line = skillPrompt(task.agent, skill, input);
  const reports = task.agent === "claude";
  const step = recordStep(db, {
    taskId: task.id,
    runId: opts.runId,
    skill,
    input,
    mode: opts.mode,
    status: reports ? "sent" : "running",
  });
  try {
    const { session, resumed } = startTask(db, task.id, {
      ...opts,
      mode: "resume",
      initialPrompt: line,
    });
    db.prepare("UPDATE steps SET session_id = ? WHERE id = ?").run(session.id, step.id);
    // the prompt is on the command line, so there is no Enter to resend
    const confirmed =
      !reports || waitForRunning(db, null, step.id, { timeoutMs: opts.timeoutMs ?? 20_000 });
    return { step: getStep(db, step.id), line, confirmed, launched: true, resumed };
  } catch (err) {
    db.prepare("UPDATE steps SET status = 'abandoned' WHERE id = ?").run(step.id);
    throw err;
  }
}

/** Show the task's live agent on the right of "main", launching one if asked. */
export function openTask(db: Db, taskId: number, opts: SwitchOptions): OpenResult {
  const task = getTask(db, taskId);
  let session = liveSession(db, task.id);
  let launched = false;
  let resumed = false;
  if (!session) {
    if (!opts.start) {
      throw new TamError(
        "NOT_FOUND",
        `task #${task.id} has no live session`,
        `open it with \`tandem open ${task.id}\``,
      );
    }
    ({ session, resumed } = startTask(db, task.id, { ...opts, mode: opts.start }));
    launched = true;
  }
  const name = ensureWorkspace(opts.root);
  showPane(name, session.tmuxPane as string, (out) => {
    if (out.role !== "agent") return out.role || "home";
    const s = findSession(db, out.sessionId);
    return s ? `a${s.taskId}` : "agent";
  });
  return { session, launched, resumed };
}

/**
 * Mark live sessions whose tmux pane no longer exists as stopped ("pane gone"). Skips
 * entirely if the tmux server can't be reached, so a misconfigured socket never wipes
 * out sessions. Returns the ids it stopped.
 */
export function reconcileSessions(db: Db): string[] {
  if (!tmuxServerRunning()) return [];
  const live = livePaneIds();
  const stopped: string[] = [];
  for (const s of listSessions(db, { live: true })) {
    if (s.tmuxPane && !live.has(s.tmuxPane) && endSession(db, s.id, "pane gone")) {
      stopped.push(s.id);
    }
  }
  return stopped;
}

/**
 * Stop the task's live agent: kill its pane and end the session. The task stays open, so
 * ⏎ / `tandem open` starts it again (continuing the conversation for Claude). Returns the
 * stopped session, or undefined if nothing was running.
 */
export function stopTask(db: Db, taskId: number): Session | undefined {
  const session = getActiveSession(db, getTask(db, taskId).id);
  if (!session) return undefined;
  if (session.tmuxPane) killPane(session.tmuxPane);
  endSession(db, session.id, "stopped by you");
  return findSession(db, session.id);
}
