// Child-task results delivered to the parent task.
import { getCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { TamError } from "./errors";
import { NOW } from "./sql";
import { getTask } from "./tasks";
import { type Handoff, type HandoffOutcome, SubmitHandoffInput } from "./types";

interface HandoffRow {
  id: number;
  child_task_id: number;
  parent_task_id: number;
  outcome: HandoffOutcome;
  summary: string;
  checkpoint_id: number | null;
  git_branch: string | null;
  git_commit: string | null;
  delivered_at: string | null;
  created_at: string;
}

const toHandoff = (r: HandoffRow): Handoff => ({
  id: r.id,
  childTaskId: r.child_task_id,
  parentTaskId: r.parent_task_id,
  outcome: r.outcome,
  summary: r.summary,
  checkpointId: r.checkpoint_id,
  gitBranch: r.git_branch,
  gitCommit: r.git_commit,
  deliveredAt: r.delivered_at,
  createdAt: r.created_at,
});

export function submitHandoff(db: Db, input: SubmitHandoffInput): Handoff {
  const h = SubmitHandoffInput.parse(input);
  return db
    .transaction(() => {
      const child = getTask(db, h.childTaskId);
      if (child.parentTaskId === null) {
        throw new TamError(
          "NO_PARENT",
          `task ${child.id} is not a delegated child task`,
          "save a checkpoint instead",
        );
      }
      if (h.checkpointId !== undefined) {
        const cp = getCheckpoint(db, h.checkpointId);
        if (!cp || cp.taskId !== child.id) {
          throw new TamError(
            "INVALID_INPUT",
            `checkpoint ${h.checkpointId} does not belong to task ${child.id}`,
          );
        }
      }
      const row = db
        .prepare(
          `INSERT INTO handoffs (child_task_id, parent_task_id, outcome, summary, checkpoint_id, git_branch, git_commit)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          child.id,
          child.parentTaskId,
          h.outcome,
          h.summary,
          h.checkpointId ?? null,
          h.git?.branch ?? child.branch,
          h.git?.commit ?? null,
        ) as HandoffRow;
      return toHandoff(row);
    })
    .immediate();
}

/** Handoffs for a parent task. Reading does not mark them delivered. */
export function listHandoffs(
  db: Db,
  parentTaskId: number,
  opts: { unreadOnly?: boolean } = {},
): Handoff[] {
  const unreadOnly = opts.unreadOnly ?? true;
  const rows = db
    .prepare(
      `SELECT * FROM handoffs WHERE parent_task_id = ? ${unreadOnly ? "AND delivered_at IS NULL" : ""} ORDER BY id`,
    )
    .all(parentTaskId) as HandoffRow[];
  return rows.map(toHandoff);
}

/**
 * Atomically fetch the parent's undelivered handoffs and mark them delivered. Used when
 * injecting results into the parent's next prompt, so each is delivered exactly once.
 */
export function takeUndeliveredHandoffs(db: Db, parentTaskId: number): Handoff[] {
  return db
    .transaction(() => {
      const rows = db
        .prepare(
          `UPDATE handoffs SET delivered_at = ${NOW}
         WHERE parent_task_id = ? AND delivered_at IS NULL RETURNING *`,
        )
        .all(parentTaskId) as HandoffRow[];
      return rows.map(toHandoff).sort((a, b) => a.id - b.id);
    })
    .immediate();
}

/** Handoffs a child task submitted to its parent, oldest first. */
export function listHandoffsFrom(db: Db, childTaskId: number): Handoff[] {
  const rows = db
    .prepare("SELECT * FROM handoffs WHERE child_task_id = ? ORDER BY id")
    .all(childTaskId) as HandoffRow[];
  return rows.map(toHandoff);
}
