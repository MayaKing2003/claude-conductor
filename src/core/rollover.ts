// Session rollover: before a Claude session's context fills, the agent updates the task's
// summary (a checkpoint) and a fresh session continues from it.
//
// The status line (`baton statusline`) reports context use; at the threshold the session
// is marked due. At the end of the agent's turn the Stop hook asks for the summary
// (asked); at the next Stop a detached `baton rollover` starts the new session, swaps it
// into view if the old one was showing, and ends the old one (rolling, then done).
import { spawn } from "node:child_process";
import { readSettings } from "./config";
import type { Db } from "./db";
import { snapshotOnEnd } from "./drift";
import { activeRun, resumeFlow } from "./flows";
import { mainRepoRoot, TAM_BIN } from "./launch";
import { wakeOnStop } from "./leases";
import { endSession, findSession, getSession } from "./sessions";
import { NOW } from "./sql";
import { sleepSync } from "./steps";
import { startTask } from "./switch";
import { killPane, workspaceName } from "./tmux";
import type { Session } from "./types";
import { paneInView, showPane } from "./workspace";

/** How to write the summary a fresh session (or a compaction) continues from. */
export const SUMMARY_GUIDE = [
  "Write it for an agent that can't see this conversation. Keep paths, names, commands and",
  "error text exact. Quote the person's instructions (latest last); write a changed one as",
  "'X (replaces earlier: Y)' and an unclear conflict as 'UNRESOLVED: X vs Y'. Say what is",
  "in progress and the very next action. For each thing done, say how it was checked; list",
  "what isn't verified. Include failed approaches and the person's corrections, decisions",
  "with their reasons, and the files touched or essential to read. Update the previous",
  "summary rather than starting over. Leave out raw tool output and anything stale. As",
  "short as possible without losing any of that: usually 200-800 words.",
].join(" ");

export const ROLLOVER_REQUEST = `[baton] This session's context is nearly full, so Baton will continue the task in a fresh session. Before that, update the task's summary: call save_checkpoint with requests, current, completed, decisions, tried, files, verification, blockers and nextSteps. ${SUMMARY_GUIDE} Then end your turn; don't start new work.`;

export interface ContextUse {
  /** Percent of the context used before Claude would compact (0-100). */
  pct: number | null;
  tokens: number | null;
  size: number | null;
}

/** Context use from the status line's input. */
export function contextUse(input: unknown): ContextUse {
  const cw = (input as { context_window?: Record<string, unknown> } | null)?.context_window;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const tokens = num(cw?.total_input_tokens);
  const size = num(cw?.context_window_size);
  const pct = num(cw?.used_percentage) ?? (tokens !== null && size ? (tokens * 100) / size : null);
  return { pct, tokens, size };
}

/** Status line: save the session's context use; mark it due for rollover at the threshold. */
export function noteContext(db: Db, sessionId: string, use: ContextUse): boolean {
  const session = findSession(db, sessionId);
  if (!session || session.status === "stopped") return false;
  db.prepare(
    "UPDATE sessions SET context_pct = ?, context_tokens = ?, context_size = ? WHERE id = ?",
  ).run(use.pct, use.tokens, use.size, sessionId);
  const at = readSettings().rollover;
  if (at === false || use.pct === null || use.pct < at || session.agent !== "claude") return false;
  const r = db
    .prepare(
      `UPDATE sessions SET rollover = 'due', rollover_at = ${NOW} WHERE id = ? AND rollover IS NULL`,
    )
    .run(sessionId);
  return r.changes > 0;
}

function rolloverState(db: Db, sessionId: string): { state: string | null; at: string | null } {
  const row = db
    .prepare("SELECT rollover, rollover_at FROM sessions WHERE id = ?")
    .get(sessionId) as { rollover: string | null; rollover_at: string | null } | undefined;
  return { state: row?.rollover ?? null, at: row?.rollover_at ?? null };
}

const setState = (db: Db, sessionId: string, state: string) =>
  db
    .prepare(`UPDATE sessions SET rollover = ?, rollover_at = ${NOW} WHERE id = ?`)
    .run(state, sessionId);

/**
 * Stop hook, before anything else: the summary request when the session is due; once the
 * agent has answered it, start the rollover (detached) and return "rolling" so nothing
 * else (a flow's next step) starts in the old session.
 */
export function rolloverOnStop(
  db: Db,
  session: Session,
  start: (s: Session) => void = startRollover,
): string | "rolling" | undefined {
  const { state, at } = rolloverState(db, session.id);
  if (state === "due") {
    setState(db, session.id, "asked");
    return ROLLOVER_REQUEST;
  }
  if (state !== "asked") return undefined;
  const saved = db
    .prepare("SELECT 1 FROM checkpoints WHERE session_id = ? AND created_at >= ? LIMIT 1")
    .get(session.id, at);
  if (!saved) snapshotOnEnd(db, session.id); // never loop: the automatic summary will do
  setState(db, session.id, "rolling");
  start(session);
  return "rolling";
}

/** Its own process: it waits for this turn to end, and ends this agent. */
function startRollover(session: Session): void {
  const child = spawn(process.execPath, [TAM_BIN, "rollover", session.id], {
    cwd: session.cwd,
    detached: true,
    stdio: "ignore",
  });
  child.on("error", () => {}); // a hook never crashes over it; the session just doesn't roll
  child.unref();
}

export interface RolloverResult {
  from: string;
  to: Session;
  /** The flow step the new session started with, if a flow was running. */
  flowStep?: string;
}

/**
 * `baton rollover <session>`: once the old agent is idle, start a fresh session for the
 * task (a running flow resumes in it; a pending write wake-up is passed on), show it
 * where the old one was, and end the old one.
 */
export function rollSession(
  db: Db,
  sessionId: string,
  opts: { dbPath: string; idleWaitMs?: number },
): RolloverResult {
  const deadline = Date.now() + (opts.idleWaitMs ?? 60_000);
  while (Date.now() < deadline && getSession(db, sessionId).status === "working") sleepSync(250);
  const old = getSession(db, sessionId);
  const root = mainRepoRoot(old.cwd);
  const ws = workspaceName(root);
  let inView = false;
  try {
    inView = paneInView(ws)?.id === old.tmuxPane;
  } catch {
    // no workspace
  }
  endSession(db, old.id, "rolled over");
  let to: Session;
  let flowStep: string | undefined;
  try {
    const run = activeRun(db, old.taskId);
    if (run?.status === "running") {
      const r = resumeFlow(db, old.taskId, { root, dbPath: opts.dbPath });
      flowStep = r.finished ? undefined : r.step.skill;
    }
    const live = db
      .prepare("SELECT id FROM sessions WHERE task_id = ? AND status <> 'stopped'")
      .get(old.taskId) as { id: string } | undefined;
    to = live
      ? getSession(db, live.id)
      : startTask(db, old.taskId, {
          root,
          dbPath: opts.dbPath,
          mode: "new",
          initialPrompt: wakeOnStop(db, old.taskId),
        }).session;
  } catch (err) {
    // the new session didn't start: bring the old one back rather than lose the agent
    db.prepare(
      "UPDATE sessions SET status = 'idle', exit_reason = NULL, ended_at = NULL, rollover = NULL WHERE id = ?",
    ).run(old.id);
    throw err;
  }
  if (inView && to.tmuxPane) {
    showPane(ws, to.tmuxPane, () => `a${old.taskId}`);
  }
  if (old.tmuxPane) killPane(old.tmuxPane);
  setState(db, old.id, "done");
  return { from: old.id, to, flowStep };
}
