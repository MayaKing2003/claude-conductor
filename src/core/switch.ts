// Bringing a task's agent into view in the workspace.
import type { Db } from "./db";
import { TamError } from "./errors";
import { launchSession } from "./launch";
import {
  endSession,
  findResumableConversation,
  findSession,
  getActiveSession,
  listSessions,
} from "./sessions";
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
  opts: { root: string; dbPath: string; mode: StartMode },
): { session: Session; resumed: boolean } {
  // only Claude Code conversations can be continued; other agents start from the brief
  const previous =
    opts.mode === "resume" && getTask(db, taskId).agent === "claude"
      ? findResumableConversation(db, taskId)
      : undefined;
  const { session } = launchSession(db, taskId, {
    root: opts.root,
    dbPath: opts.dbPath,
    resumeClaudeSessionId: previous,
  });
  return { session, resumed: previous !== undefined };
}

/** Show the task's live agent on the right of "main", launching one if asked. */
export function openTask(db: Db, taskId: number, opts: SwitchOptions): OpenResult {
  const task = getTask(db, taskId);
  let session = getActiveSession(db, task.id);
  // A live session whose pane is gone is really stopped.
  if (session && (!session.tmuxPane || !livePaneIds().has(session.tmuxPane))) {
    endSession(db, session.id, "pane gone");
    session = undefined;
  }
  let launched = false;
  let resumed = false;
  if (!session) {
    if (!opts.start) {
      throw new TamError(
        "NOT_FOUND",
        `task #${task.id} has no live session`,
        `open it with \`baton open ${task.id}\``,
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
 * ⏎ / `baton open` starts it again (continuing the conversation for Claude). Returns the
 * stopped session, or undefined if nothing was running.
 */
export function stopTask(db: Db, taskId: number): Session | undefined {
  const session = getActiveSession(db, getTask(db, taskId).id);
  if (!session) return undefined;
  if (session.tmuxPane) killPane(session.tmuxPane);
  endSession(db, session.id, "stopped by you");
  return findSession(db, session.id);
}
