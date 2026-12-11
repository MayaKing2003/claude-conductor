// Session rollover: before a Claude session's context fills, the agent updates the task's
// summary (a checkpoint) and a fresh session continues from it.
//
// The status line (`tandem statusline`) reports context use; at the threshold the session
// is marked due. At the end of the agent's turn the Stop hook asks for the summary
// (asked); at the next Stop a detached `tandem rollover` starts the new session, swaps it
// into view if the old one was showing, and ends the old one (rolling, then done).
import { spawn } from "node:child_process";
import { readSettings } from "./config";
import type { Db } from "./db";
import { snapshotOnEnd } from "./drift";
import { activeRun, advanceRun, lastRunStep } from "./flows";
import { mainRepoRoot, TAM_BIN } from "./launch";
import { wakeOnStop } from "./leases";
import { endSession, findSession, getSession } from "./sessions";
import { skillPrompt } from "./skills";
import { NOW } from "./sql";
import { sleepSync, typeLine } from "./steps";
import { startTask } from "./switch";
import { getTask } from "./tasks";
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

export const ROLLOVER_REQUEST = `[tandem] This session's context is nearly full, so Tandem will continue the task in a fresh session. Before that, update the task's summary: call save_checkpoint with requests, current, completed, decisions, tried, files, verification, blockers and nextSteps. ${SUMMARY_GUIDE} Then end your turn; don't start new work.`;

export interface ContextUse {
  /** Percent of the context window used, as Claude reports it (0-100). */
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

/** After a failed rollover, wait this long before asking again. */
const RETRY_MINUTES = 30;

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
      `UPDATE sessions SET rollover = 'due', rollover_at = ${NOW} WHERE id = ? AND rollover IS NULL
         AND (rollover_at IS NULL OR rollover_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${RETRY_MINUTES} minutes'))`,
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

const setState = (db: Db, sessionId: string, state: string | null) =>
  db
    .prepare(`UPDATE sessions SET rollover = ?, rollover_at = ${NOW} WHERE id = ?`)
    .run(state, sessionId);

/** A stuck 'rolling' (the detached process never ran) stops blocking after this long. */
const STUCK_MS = 10 * 60_000;

/** First prompt of a subtask's fresh session when nothing else is pending. */
export const CONTINUE_PROMPT =
  "[tandem] This is a fresh session for your task: the previous one's context was nearly full. Your summary is in the brief above. Carry on from what's in progress and the next steps.";

/**
 * What the session would be told next at the end of this turn, applying the flow's gates
 * now (a blocked step halts, a finished flow pings). A step left in flight is resent in
 * the fresh session instead (see rollSession), so it isn't nudged here.
 */
function heldBackNext(db: Db, session: Session): string | undefined {
  const run = activeRun(db, session.taskId);
  const last = run ? lastRunStep(db, run) : undefined;
  const inFlight =
    run?.status === "running" && (last?.status === "sent" || last?.status === "running");
  let next: string | undefined;
  if (run && !inFlight) {
    const a = advanceRun(db, run, session.cwd, "stop");
    // a next step is recorded as in flight; rollSession sends it as its own line
    if (a.kind === "continue" && !a.step) next = a.text;
  }
  return next ?? wakeOnStop(db, session.taskId);
}

/**
 * Stop hook, before anything else: the summary request when the session is due (holding
 * back whatever came next for the fresh session); once the agent has answered it, start
 * the rollover (detached) and return "rolling" so nothing else starts in the old session.
 */
export function rolloverOnStop(
  db: Db,
  session: Session,
  start: (s: Session) => void = startRollover,
): string | "rolling" | undefined {
  const { state, at } = rolloverState(db, session.id);
  if (state === "due") {
    const next = heldBackNext(db, session);
    db.prepare(
      `UPDATE sessions SET rollover = 'asked', rollover_at = ${NOW}, rollover_next = ? WHERE id = ?`,
    ).run(next ?? null, session.id);
    return ROLLOVER_REQUEST;
  }
  if (state === "rolling" && at && Date.now() - Date.parse(at) > STUCK_MS) {
    setState(db, session.id, null); // it can roll again once it's due
    return undefined;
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
  child.on("error", () => {}); // a hook never crashes over it; STUCK_MS frees the state
  child.unref();
}

export interface RolloverResult {
  from: string;
  /** The fresh session; missing when the rollover didn't happen (`skipped` says why). */
  to?: Session;
  skipped?: string;
  /** The flow step the new session started with, if a flow was running. */
  flowStep?: string;
}

/**
 * `tandem rollover <session>`: once the old agent is idle, start a fresh session for the
 * task, show it where the old one was, and end the old one. The fresh session gets the
 * flow step that was in flight, or what the old one would have been told next, or (a
 * subtask, which works on its own) a prompt to carry on.
 */
export function rollSession(
  db: Db,
  sessionId: string,
  opts: { dbPath: string; idleWaitMs?: number },
): RolloverResult {
  const deadline = Date.now() + (opts.idleWaitMs ?? 60_000);
  const busy = (s: Session) => s.status === "working" || s.status === "waiting";
  while (Date.now() < deadline && busy(getSession(db, sessionId))) sleepSync(250);
  // read and mark as one: a Stop landing in between would see "rolling" and do nothing,
  // and the rollover would then wait for a turn that already ended
  const old = db
    .transaction(() => {
      const s = getSession(db, sessionId);
      if (busy(s)) db.prepare("UPDATE sessions SET rollover = 'asked' WHERE id = ?").run(s.id);
      return s;
    })
    .immediate();
  if (old.status === "stopped") {
    // the person closed it meanwhile; the summary is saved, the next start is fresh
    setState(db, old.id, "done");
    return { from: old.id, skipped: "the session already ended" };
  }
  if (busy(old)) {
    // the person (or a permission prompt) has it busy: never cut a turn short; roll at the
    // end of this one instead (the summary is already saved, so it won't be asked again)
    return { from: old.id, skipped: "the agent is busy; it rolls over when this turn ends" };
  }
  let to: Session;
  let flowStep: string | undefined;
  let inView = false;
  let ws = "";
  let held: string | null = null;
  let resent: { id: number; status: string; session_id: string | null } | undefined;
  try {
    const root = mainRepoRoot(old.cwd);
    ws = workspaceName(root);
    try {
      inView = paneInView(ws)?.id === old.tmuxPane;
    } catch {
      // no workspace
    }
    const task = getTask(db, old.taskId);
    held = (
      db.prepare("SELECT rollover_next FROM sessions WHERE id = ?").get(old.id) as {
        rollover_next: string | null;
      }
    ).rollover_next;
    endSession(db, old.id, "rolled over");
    let initialPrompt = held ?? undefined;
    const run = activeRun(db, old.taskId);
    const last = run?.status === "running" ? lastRunStep(db, run) : undefined;
    if (last && (last.status === "sent" || last.status === "running")) {
      // the step goes on in the fresh session: send its line again, confirmed as it starts
      resent = db
        .prepare("SELECT id, status, session_id FROM steps WHERE id = ?")
        .get(last.id) as typeof resent;
      db.prepare("UPDATE steps SET status = 'sent', session_id = NULL WHERE id = ?").run(last.id);
      initialPrompt = skillPrompt(task.agent, last.skill, last.input);
      flowStep = last.skill;
    }
    if (!initialPrompt && task.parentTaskId !== null) initialPrompt = CONTINUE_PROMPT;
    const live = db
      .prepare("SELECT id FROM sessions WHERE task_id = ? AND status <> 'stopped'")
      .get(old.taskId) as { id: string } | undefined;
    to = live
      ? getSession(db, live.id)
      : startTask(db, old.taskId, { root, dbPath: opts.dbPath, mode: "new", initialPrompt })
          .session;
  } catch (err) {
    // the new session didn't start: bring the old one back rather than lose the agent, and
    // wait a while before trying again (rollover_at is the backoff clock)
    db.prepare(
      `UPDATE sessions SET status = 'idle', exit_reason = NULL, ended_at = NULL, rollover = NULL,
         rollover_at = ${NOW} WHERE id = ?`,
    ).run(old.id);
    // and undo what was moved to the new session: the flow step goes back to the old one,
    // and what it would have been told next is told now (it's idle, so typing is safe)
    if (resent) {
      db.prepare("UPDATE steps SET status = ?, session_id = ? WHERE id = ?").run(
        resent.status,
        resent.session_id,
        resent.id,
      );
    }
    if (held && old.tmuxPane) {
      try {
        typeLine(old.tmuxPane, held);
      } catch {
        // its pane is gone too; the next session starts from the saved summary
      }
    }
    throw err;
  }
  if (inView && to.tmuxPane) {
    try {
      showPane(ws, to.tmuxPane, () => `a${old.taskId}`);
    } catch {
      // the window moved or closed; the new agent runs either way, and the old one must end
    }
  }
  if (old.tmuxPane) killPane(old.tmuxPane);
  setState(db, old.id, "done");
  return { from: old.id, to, flowStep };
}
