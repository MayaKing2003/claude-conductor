// Bringing a task's agent into view in the workspace.
import type { Db } from "./db";
import { TamError } from "./errors";
import { launchSession } from "./launch";
import { endSession, findSession, getActiveSession, listSessions } from "./sessions";
import { getTask } from "./tasks";
import { livePaneIds, tmuxServerRunning } from "./tmux";
import type { Session } from "./types";
import { ensureWorkspace, showPane } from "./workspace";

export interface SwitchOptions {
  root: string;
  dbPath: string;
  /** Start a session if the task has none. */
  start?: boolean;
}

/** Show the task's live agent on the right of "main"; returns its session. */
export function switchToTask(db: Db, taskId: number, opts: SwitchOptions): Session {
  const task = getTask(db, taskId);
  let session = getActiveSession(db, task.id);
  // A live session whose pane is gone is really stopped.
  if (session && (!session.tmuxPane || !livePaneIds().has(session.tmuxPane))) {
    endSession(db, session.id, "pane gone");
    session = undefined;
  }
  if (!session) {
    if (!opts.start) {
      throw new TamError(
        "NOT_FOUND",
        `task #${task.id} has no live session`,
        `start one with \`tam start ${task.id}\``,
      );
    }
    session = launchSession(db, task.id, { root: opts.root, dbPath: opts.dbPath }).session;
  }
  const name = ensureWorkspace(opts.root);
  showPane(name, session.tmuxPane as string, (out) => {
    if (out.role !== "agent") return out.role || "home";
    const s = findSession(db, out.sessionId);
    return s ? `a${s.taskId}` : "agent";
  });
  return session;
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
