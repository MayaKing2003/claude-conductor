// Checkpoint drift: work that has happened since the task's record was last updated.
// Used to nudge agents to save a checkpoint, and to snapshot automatically when a session
// ends with unsaved work, so the task's record never silently falls behind the code.
import { execFileSync } from "node:child_process";
import { getLatestCheckpoint, saveCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { gitState } from "./git";
import { formatDuration } from "./history";
import { findSession } from "./sessions";
import { NOW } from "./sql";
import { getTask } from "./tasks";
import type { Checkpoint, Session } from "./types";

export interface Drift {
  /** Subjects of commits made since the last checkpoint, newest first (capped). */
  commits: string[];
  /** Uncommitted changes in the session's checkout. */
  dirty: boolean | null;
  head: string | null;
  latest: Checkpoint | null;
}

const MAX_COMMITS = 20;
/** Nudge when this many commits aren't in any checkpoint yet. */
export const NUDGE_COMMITS = 3;
/** …or when the last checkpoint is this old and there is unsaved work. */
export const NUDGE_AGE_MS = 45 * 60_000;
/** At most one nudge per session in this window. */
export const NUDGE_EVERY_MS = 20 * 60_000;

function log(cwd: string, range: string): string[] | null {
  try {
    const out = execFileSync("git", ["log", "--format=%s", `-${MAX_COMMITS}`, range], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.split("\n").filter(Boolean);
  } catch {
    return null; // e.g. the checkpoint's commit was rebased away
  }
}

/** What happened in `cwd` since the task's latest checkpoint (or since its base). */
export function checkpointDrift(db: Db, taskId: number, cwd: string): Drift {
  const task = getTask(db, taskId);
  const latest = getLatestCheckpoint(db, taskId) ?? null;
  const git = gitState(cwd);
  const base = latest?.git.commit ?? task.baseRef;
  const commits =
    base && git.commit && base !== git.commit ? (log(cwd, `${base}..HEAD`) ?? []) : [];
  return { commits, dirty: git.dirty, head: git.commit, latest };
}

/** One line asking the agent to checkpoint, or nothing if the record is current enough. */
export function driftNudge(d: Drift, now = new Date().toISOString()): string | undefined {
  const n = d.commits.length;
  const age = d.latest ? Date.parse(now) - Date.parse(d.latest.createdAt) : null;
  const unsaved = n > 0 || d.dirty === true;
  const stale = unsaved && age !== null && age > NUDGE_AGE_MS;
  if (n < NUDGE_COMMITS && !stale) return undefined;
  const what = [
    n ? `${n}${n >= MAX_COMMITS ? "+" : ""} commit${n === 1 ? "" : "s"}` : null,
    d.dirty ? "uncommitted changes" : null,
  ]
    .filter(Boolean)
    .join(" and ");
  const since = d.latest
    ? `since the last checkpoint (${formatDuration(d.latest.createdAt, now)} ago)`
    : "and no checkpoint yet";
  return `[tandem] This task has ${what} ${since}. When you reach a stopping point, call save_checkpoint so the next session can pick up from here.`;
}

/** Nudge text for this session's next prompt, at most once per NUDGE_EVERY_MS. */
export function takeDriftNudge(
  db: Db,
  session: Session,
  now = new Date().toISOString(),
): string | undefined {
  const row = db.prepare("SELECT last_nudge_at FROM sessions WHERE id = ?").get(session.id) as
    | { last_nudge_at: string | null }
    | undefined;
  if (row?.last_nudge_at && Date.parse(now) - Date.parse(row.last_nudge_at) < NUDGE_EVERY_MS) {
    return undefined;
  }
  const text = driftNudge(checkpointDrift(db, session.taskId, session.cwd), now);
  if (text) db.prepare(`UPDATE sessions SET last_nudge_at = ${NOW} WHERE id = ?`).run(session.id);
  return text;
}

/**
 * When a session ends with work the record doesn't have (new commits, or uncommitted
 * changes not already captured), save an automatic checkpoint. It lists the commits as
 * completed and carries the last checkpoint's decisions, blockers and next steps forward,
 * so the next session's brief loses nothing. Returns the checkpoint, if one was saved.
 */
export function snapshotOnEnd(db: Db, sessionId: string): Checkpoint | undefined {
  const session = findSession(db, sessionId);
  if (!session) return undefined;
  let d: Drift;
  try {
    d = checkpointDrift(db, session.taskId, session.cwd);
  } catch {
    return undefined; // cwd gone (worktree removed) or similar: nothing to record
  }
  const capturedDirty =
    d.latest !== null && d.latest.git.commit === d.head && d.latest.git.dirty === true;
  if (d.commits.length === 0 && !(d.dirty && !capturedDirty)) return undefined;
  const prev = d.latest;
  return saveCheckpoint(db, {
    taskId: session.taskId,
    sessionId: session.id,
    kind: "auto",
    // carry the last summary forward: the brief reads only the latest checkpoint
    requests: prev?.requests ?? [],
    current: prev?.current ?? undefined,
    completed: [...(prev?.completed ?? []), ...[...d.commits].reverse().map((c) => `commit: ${c}`)],
    decisions: prev?.decisions ?? [],
    tried: prev?.tried ?? [],
    files: prev?.files ?? [],
    verification: prev?.verification ?? [],
    blockers: prev?.blockers ?? [],
    nextSteps: prev?.nextSteps ?? [],
    notes: [
      "Automatic snapshot when the session ended without saving a checkpoint.",
      d.dirty ? "There are uncommitted changes in the worktree." : "",
    ]
      .filter(Boolean)
      .join(" "),
    git: gitState(session.cwd),
  });
}
