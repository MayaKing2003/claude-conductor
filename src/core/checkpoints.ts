// Structured checkpoints: the saved context any new session resumes from. With history
// off, saving one deletes the task's older ones.
import { readSettings } from "./config";
import type { Db } from "./db";
import { TamError } from "./errors";
import { getSession } from "./sessions";
import { parseJsonArray } from "./sql";
import { getTask } from "./tasks";
import {
  type Checkpoint,
  type CheckpointKind,
  SaveCheckpointInput,
  type VerificationItem,
} from "./types";

interface CheckpointRow {
  id: number;
  task_id: number;
  session_id: string | null;
  kind: CheckpointKind;
  completed: string;
  decisions: string;
  verification: string;
  blockers: string;
  next_steps: string;
  requests: string;
  current: string | null;
  tried: string;
  files: string;
  notes: string | null;
  git_branch: string | null;
  git_commit: string | null;
  git_dirty: 0 | 1 | null;
  created_at: string;
}

const toCheckpoint = (r: CheckpointRow): Checkpoint => ({
  id: r.id,
  taskId: r.task_id,
  sessionId: r.session_id,
  kind: r.kind,
  requests: parseJsonArray(r.requests),
  current: r.current,
  completed: parseJsonArray(r.completed),
  decisions: parseJsonArray(r.decisions),
  verification: parseJsonArray<VerificationItem>(r.verification),
  blockers: parseJsonArray(r.blockers),
  nextSteps: parseJsonArray(r.next_steps),
  tried: parseJsonArray(r.tried),
  files: parseJsonArray(r.files),
  notes: r.notes,
  git: {
    branch: r.git_branch,
    commit: r.git_commit,
    dirty: r.git_dirty === null ? null : r.git_dirty === 1,
  },
  createdAt: r.created_at,
});

export function saveCheckpoint(db: Db, input: SaveCheckpointInput): Checkpoint {
  const c = SaveCheckpointInput.parse(input);
  return db
    .transaction(() => {
      getTask(db, c.taskId);
      if (c.sessionId !== undefined) {
        const s = getSession(db, c.sessionId);
        if (s.taskId !== c.taskId) {
          throw new TamError(
            "INVALID_INPUT",
            `session ${s.id} belongs to task ${s.taskId}, not ${c.taskId}`,
          );
        }
      }
      const dirty = c.git?.dirty;
      const row = db
        .prepare(
          `INSERT INTO checkpoints
           (task_id, session_id, kind, completed, decisions, verification, blockers, next_steps,
            requests, current, tried, files, notes, git_branch, git_commit, git_dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          c.taskId,
          c.sessionId ?? null,
          c.kind,
          JSON.stringify(c.completed),
          JSON.stringify(c.decisions),
          JSON.stringify(c.verification),
          JSON.stringify(c.blockers),
          JSON.stringify(c.nextSteps),
          JSON.stringify(c.requests),
          c.current ?? null,
          JSON.stringify(c.tried),
          JSON.stringify(c.files),
          c.notes ?? null,
          c.git?.branch ?? null,
          c.git?.commit ?? null,
          dirty === undefined || dirty === null ? null : dirty ? 1 : 0,
        ) as CheckpointRow;
      // history off: the latest summary is all a task keeps
      if (!readSettings().history) {
        db.prepare("DELETE FROM checkpoints WHERE task_id = ? AND id < ?").run(c.taskId, row.id);
      }
      return toCheckpoint(row);
    })
    .immediate();
}

export function getLatestCheckpoint(
  db: Db,
  taskId: number,
  opts: { kind?: CheckpointKind } = {},
): Checkpoint | undefined {
  const row = (
    opts.kind
      ? db
          .prepare(
            "SELECT * FROM checkpoints WHERE task_id = ? AND kind = ? ORDER BY id DESC LIMIT 1",
          )
          .get(taskId, opts.kind)
      : db
          .prepare("SELECT * FROM checkpoints WHERE task_id = ? ORDER BY id DESC LIMIT 1")
          .get(taskId)
  ) as CheckpointRow | undefined;
  return row && toCheckpoint(row);
}

export function getCheckpoint(db: Db, id: number): Checkpoint | undefined {
  const row = db.prepare("SELECT * FROM checkpoints WHERE id = ?").get(id) as
    | CheckpointRow
    | undefined;
  return row && toCheckpoint(row);
}

export function listCheckpoints(db: Db, taskId: number, limit = 20): Checkpoint[] {
  const rows = db
    .prepare("SELECT * FROM checkpoints WHERE task_id = ? ORDER BY id DESC LIMIT ?")
    .all(taskId, limit) as CheckpointRow[];
  return rows.map(toCheckpoint);
}

/** Every checkpoint for a task, oldest first. */
export function listAllCheckpoints(db: Db, taskId: number): Checkpoint[] {
  const rows = db
    .prepare("SELECT * FROM checkpoints WHERE task_id = ? ORDER BY id")
    .all(taskId) as CheckpointRow[];
  return rows.map(toCheckpoint);
}
