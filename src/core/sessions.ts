// Agent sessions. Each row is one launch of an agent for a task.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { Db } from "./db";
import { TamError } from "./errors";
import { NOW, notFound, sqliteCode } from "./sql";
import { getTask } from "./tasks";
import type { AgentName, Session, SessionStatus } from "./types";

interface SessionRow {
  id: string;
  task_id: number;
  agent: AgentName;
  claude_session_id: string;
  transcript_path: string | null;
  tmux_pane: string | null;
  cwd: string;
  status: SessionStatus;
  status_changed_at: string | null;
  exit_reason: string | null;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
  rollover?: string | null;
}

const toSession = (r: SessionRow): Session => ({
  id: r.id,
  taskId: r.task_id,
  agent: r.agent ?? "claude",
  claudeSessionId: r.claude_session_id,
  transcriptPath: r.transcript_path,
  tmuxPane: r.tmux_pane,
  cwd: r.cwd,
  status: r.status,
  statusChangedAt: r.status_changed_at ?? r.started_at,
  exitReason: r.exit_reason,
  startedAt: r.started_at,
  updatedAt: r.updated_at,
  endedAt: r.ended_at,
});

export interface StartSessionInput {
  taskId: number;
  cwd: string;
  /** Pass the previous session's id to resume it; omitted → a fresh Claude session id. */
  claudeSessionId?: string;
  tmuxPane?: string;
  agent?: AgentName;
}

/**
 * Reserve a session record before any external resource (pane, process) is created.
 * Fails with CONFLICT if the task already has a live session.
 */
export function startSession(db: Db, input: StartSessionInput): Session {
  return db
    .transaction(() => {
      const task = getTask(db, input.taskId);
      if (task.lifecycle !== "open") {
        throw new TamError(
          "NOT_OPEN",
          `task ${task.id} is ${task.lifecycle}`,
          `reopen it with \`tandem task reopen ${task.id}\``,
        );
      }
      try {
        const row = db
          .prepare(
            `INSERT INTO sessions (id, task_id, agent, claude_session_id, tmux_pane, cwd, status_changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ${NOW}) RETURNING *`,
          )
          .get(
            randomUUID(),
            task.id,
            input.agent ?? "claude",
            input.claudeSessionId ?? randomUUID(),
            input.tmuxPane ?? null,
            input.cwd,
          ) as SessionRow;
        return toSession(row);
      } catch (err) {
        if (sqliteCode(err) === "SQLITE_CONSTRAINT_UNIQUE") {
          const live = getActiveSession(db, task.id);
          throw new TamError(
            "CONFLICT",
            `task ${task.id} already has a live session${live ? ` (${live.id}, ${live.status})` : ""}`,
            "switch to it, or stop it before starting another",
          );
        }
        throw err;
      }
    })
    .immediate();
}

export function findSession(db: Db, id: string): Session | undefined {
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  return row && toSession(row);
}

export function getSession(db: Db, id: string): Session {
  const s = findSession(db, id);
  if (!s) throw notFound("session", id);
  return s;
}

/** The task's live (not stopped) session, if any. */
export function getActiveSession(db: Db, taskId: number): Session | undefined {
  const row = db
    .prepare("SELECT * FROM sessions WHERE task_id = ? AND status <> 'stopped'")
    .get(taskId) as SessionRow | undefined;
  return row && toSession(row);
}

/** Most recent session for a task (live or not), e.g. to resume it. */
export function getLatestSession(db: Db, taskId: number): Session | undefined {
  const row = db
    .prepare(
      "SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
    )
    .get(taskId) as SessionRow | undefined;
  return row && toSession(row);
}

export function listSessions(db: Db, filter: { taskId?: number; live?: boolean } = {}): Session[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.taskId !== undefined) {
    where.push("task_id = ?");
    params.push(filter.taskId);
  }
  if (filter.live) where.push("status <> 'stopped'");
  const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY started_at, rowid`;
  return (db.prepare(sql).all(...params) as SessionRow[]).map(toSession);
}

export function setSessionPane(db: Db, id: string, tmuxPane: string): void {
  const r = db
    .prepare(`UPDATE sessions SET tmux_pane = ?, updated_at = ${NOW} WHERE id = ?`)
    .run(tmuxPane, id);
  if (r.changes === 0) throw notFound("session", id);
}

/**
 * Record a status reported by a hook. A stopped session never changes again, so late
 * events from a dead or replaced process are ignored. Returns whether it was applied.
 */
export function recordSessionStatus(db: Db, id: string, status: SessionStatus): boolean {
  if (status === "stopped") return endSession(db, id, null);
  const r = db
    .prepare(
      `UPDATE sessions SET
         status_changed_at = CASE WHEN status = ? THEN status_changed_at ELSE ${NOW} END,
         status = ?, updated_at = ${NOW}
       WHERE id = ? AND status <> 'stopped'`,
    )
    .run(status, status, id);
  return r.changes > 0;
}

/** Mark a session stopped. Returns false if it was already stopped (or doesn't exist). */
export function endSession(db: Db, id: string, exitReason: string | null): boolean {
  const r = db
    .prepare(
      `UPDATE sessions SET status = 'stopped', exit_reason = ?, ended_at = ${NOW}, updated_at = ${NOW},
         status_changed_at = ${NOW}
       WHERE id = ? AND status <> 'stopped'`,
    )
    .run(exitReason, id);
  return r.changes > 0;
}

/** Claude Code's session id can change mid-launch (e.g. after /clear); keep it current. */
export function setClaudeSessionId(db: Db, id: string, claudeSessionId: string): void {
  db.prepare(
    `UPDATE sessions SET claude_session_id = ?, updated_at = ${NOW} WHERE id = ? AND claude_session_id <> ?`,
  ).run(claudeSessionId, id, claudeSessionId);
}

export function setTranscriptPath(db: Db, id: string, path: string): void {
  db.prepare(
    `UPDATE sessions SET transcript_path = ?, updated_at = ${NOW}
     WHERE id = ? AND transcript_path IS NOT ?`,
  ).run(path, id, path);
}

/**
 * Claude session id of the task's latest conversation that still exists on disk. Never one
 * from before a finished rollover: that session's summary is where the task continues.
 */
export function findResumableConversation(db: Db, taskId: number): string | undefined {
  const rows = db
    .prepare(
      "SELECT * FROM sessions WHERE task_id = ? AND (transcript_path IS NOT NULL OR rollover = 'done') ORDER BY started_at DESC, rowid DESC",
    )
    .all(taskId) as SessionRow[];
  for (const r of rows) {
    if (r.rollover === "done") return undefined;
    if (r.transcript_path && existsSync(r.transcript_path)) return r.claude_session_id;
  }
  return undefined;
}
