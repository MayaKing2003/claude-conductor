// "Since you last looked": tam remembers when the user last looked at each task (opened
// it, or had its agent in view) and summarizes what happened on it since, so coming back
// to a task takes one glance instead of reading the whole transcript.
import type { Db } from "./db";
import { getTaskHistory, type HistoryEntry, historyEntries } from "./history";
import { NOW } from "./sql";
import { getTask } from "./tasks";

/** Record that the user has seen the task as of now. */
export function markViewed(db: Db, taskId: number): void {
  db.prepare(
    `INSERT INTO task_views (task_id, viewed_at) VALUES (?, ${NOW})
     ON CONFLICT (task_id) DO UPDATE SET viewed_at = excluded.viewed_at`,
  ).run(taskId);
}

export function lastViewed(db: Db, taskId: number): string | null {
  const r = db.prepare("SELECT viewed_at FROM task_views WHERE task_id = ?").get(taskId) as
    | { viewed_at: string }
    | undefined;
  return r?.viewed_at ?? null;
}

/**
 * Events that count as news, per task, since the user last looked (or since the task was
 * created, for tasks never looked at, such as ones an agent delegated). Session starts
 * are left out: you usually started them.
 */
export const NEWS_SQL = `
  WITH seen AS (
    SELECT t.id AS task_id, coalesce(v.viewed_at, t.created_at) AS since
    FROM tasks t LEFT JOIN task_views v ON v.task_id = t.id
  ), events AS (
    SELECT task_id, created_at AS at FROM checkpoints
    UNION ALL SELECT task_id, ran_at FROM verifications
    UNION ALL SELECT task_id, ended_at FROM sessions WHERE ended_at IS NOT NULL
    UNION ALL SELECT parent_task_id, created_at FROM handoffs
    UNION ALL SELECT parent_task_id, created_at FROM tasks WHERE parent_task_id IS NOT NULL
  )
  SELECT e.task_id, count(*) AS n FROM events e JOIN seen s ON s.task_id = e.task_id
  WHERE e.at > s.since GROUP BY e.task_id`;

/** Number of news events per task (tasks with none are absent). */
export function unseenCounts(db: Db): Map<number, number> {
  return new Map(
    (db.prepare(NEWS_SQL).all() as { task_id: number; n: number }[]).map((r) => [r.task_id, r.n]),
  );
}

export interface CatchUp {
  taskId: number;
  /** When the user last looked (null: never; counting from the task's creation). */
  viewedAt: string | null;
  since: string;
  /** What happened since, oldest first (the task and its subtasks). */
  entries: HistoryEntry[];
}

const NEWS_KINDS = new Set<HistoryEntry["kind"]>([
  "created",
  "session-end",
  "checkpoint",
  "verify",
  "handoff",
]);

export function catchUp(db: Db, taskId: number, now = new Date().toISOString()): CatchUp {
  const task = getTask(db, taskId);
  const viewedAt = lastViewed(db, taskId);
  const since = viewedAt ?? task.createdAt;
  const entries = historyEntries(getTaskHistory(db, taskId), now).filter(
    (e) =>
      e.at > since &&
      NEWS_KINDS.has(e.kind) &&
      // the same events unseenCounts counts: the task's own, plus subtasks created and
      // handed back (a subtask's own progress is news on the subtask)
      (e.depth === 0
        ? e.kind !== "created"
        : e.depth === 1 && (e.kind === "created" || e.kind === "handoff")),
  );
  return { taskId, viewedAt, since, entries };
}
