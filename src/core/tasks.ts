// Goals and tasks.
import type { Db } from "./db";
import { TamError } from "./errors";
import { releaseLeases, wakeWaiting } from "./leases";
import { endSession, getActiveSession } from "./sessions";
import { NOW, notFound } from "./sql";
import {
  AGENT_NAMES,
  type AgentName,
  CreateGoalInput,
  CreateTaskInput,
  type Goal,
  type Task,
  type TaskLifecycle,
} from "./types";

interface GoalRow {
  id: number;
  title: string;
  created_at: string;
}
interface TaskRow {
  id: number;
  goal_id: number;
  parent_task_id: number | null;
  title: string;
  instructions: string;
  lifecycle: TaskLifecycle;
  branch: string | null;
  worktree_path: string | null;
  base_ref: string | null;
  agent: AgentName;
  created_at: string;
  updated_at: string;
}

const toGoal = (r: GoalRow): Goal => ({ id: r.id, title: r.title, createdAt: r.created_at });
const toTask = (r: TaskRow): Task => ({
  id: r.id,
  goalId: r.goal_id,
  parentTaskId: r.parent_task_id,
  title: r.title,
  instructions: r.instructions,
  lifecycle: r.lifecycle,
  branch: r.branch,
  worktreePath: r.worktree_path,
  baseRef: r.base_ref,
  agent: r.agent ?? "claude",
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

// ---- goals ----

export function createGoal(db: Db, input: CreateGoalInput): Goal {
  const { title } = CreateGoalInput.parse(input);
  const row = db.prepare("INSERT INTO goals (title) VALUES (?) RETURNING *").get(title) as GoalRow;
  return toGoal(row);
}

export function findGoal(db: Db, id: number): Goal | undefined {
  const row = db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as GoalRow | undefined;
  return row && toGoal(row);
}

export function getGoal(db: Db, id: number): Goal {
  const goal = findGoal(db, id);
  if (!goal) throw notFound("goal", id);
  return goal;
}

export function listGoals(db: Db): Goal[] {
  return (db.prepare("SELECT * FROM goals ORDER BY id").all() as GoalRow[]).map(toGoal);
}

// ---- tasks ----

export function createTask(db: Db, input: CreateTaskInput): Task {
  const t = CreateTaskInput.parse(input);
  return db
    .transaction(() => {
      getGoal(db, t.goalId);
      if (t.parentTaskId !== undefined) {
        const parent = getTask(db, t.parentTaskId);
        if (parent.goalId !== t.goalId) {
          throw new TamError(
            "INVALID_INPUT",
            `parent task ${parent.id} belongs to goal ${parent.goalId}, not ${t.goalId}`,
          );
        }
      }
      const row = db
        .prepare(
          "INSERT INTO tasks (goal_id, parent_task_id, title, instructions) VALUES (?, ?, ?, ?) RETURNING *",
        )
        .get(t.goalId, t.parentTaskId ?? null, t.title, t.instructions) as TaskRow;
      return toTask(row);
    })
    .immediate();
}

export function findTask(db: Db, id: number): Task | undefined {
  const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
  return row && toTask(row);
}

export function getTask(db: Db, id: number): Task {
  const task = findTask(db, id);
  if (!task) throw notFound("task", id);
  return task;
}

export interface TaskFilter {
  goalId?: number;
  parentTaskId?: number | null;
  /** Defaults to open + closed (archived tasks are hidden unless asked for). */
  lifecycles?: TaskLifecycle[];
}

export function listTasks(db: Db, filter: TaskFilter = {}): Task[] {
  const where: string[] = [];
  const params: unknown[] = [];
  const lifecycles = filter.lifecycles ?? ["open", "closed"];
  where.push(`lifecycle IN (${lifecycles.map(() => "?").join(", ")})`);
  params.push(...lifecycles);
  if (filter.goalId !== undefined) {
    where.push("goal_id = ?");
    params.push(filter.goalId);
  }
  if (filter.parentTaskId === null) where.push("parent_task_id IS NULL");
  else if (filter.parentTaskId !== undefined) {
    where.push("parent_task_id = ?");
    params.push(filter.parentTaskId);
  }
  const rows = db
    .prepare(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ORDER BY id`)
    .all(...params) as TaskRow[];
  return rows.map(toTask);
}

export interface ForceOption {
  /** Stop the task's live session (in the DB) instead of refusing. */
  force?: boolean;
}

/**
 * Close, archive, or reopen a task. Refuses while a session is live unless forced. A task
 * that stops being open gives up its claims on files, and whoever waited for them is woken.
 */
export function setTaskLifecycle(
  db: Db,
  taskId: number,
  lifecycle: TaskLifecycle,
  opts: ForceOption = {},
): Task {
  const updated = db
    .transaction(() => {
      const task = getTask(db, taskId);
      if (lifecycle !== "open") {
        const live = getActiveSession(db, taskId);
        if (live) {
          if (!opts.force) {
            throw new TamError(
              "CONFLICT",
              `task ${taskId} has a live session (${live.id}, ${live.status})`,
              "save a checkpoint and stop the session first, or pass --force",
            );
          }
          endSession(db, live.id, `task ${lifecycle}`);
        }
      }
      if (task.lifecycle === lifecycle) return task;
      const row = db
        .prepare(`UPDATE tasks SET lifecycle = ?, updated_at = ${NOW} WHERE id = ? RETURNING *`)
        .get(lifecycle, taskId) as TaskRow;
      return toTask(row);
    })
    .immediate();
  if (lifecycle !== "open") releaseLeases(db, taskId); // also wakes whoever waited
  return updated;
}

export function setTaskWorktree(
  db: Db,
  taskId: number,
  wt: { branch: string; worktreePath: string; baseRef: string | null },
): Task {
  const row = db
    .prepare(
      `UPDATE tasks SET branch = ?, worktree_path = ?, base_ref = ?, updated_at = ${NOW} WHERE id = ? RETURNING *`,
    )
    .get(wt.branch, wt.worktreePath, wt.baseRef, taskId) as TaskRow | undefined;
  if (!row) throw notFound("task", taskId);
  return toTask(row);
}

/**
 * Delete a task and its sessions, checkpoints, and handoffs. Its git branch and worktree
 * (if any) are left alone. Refuses if the task has children, or a live session unless forced.
 */
export function deleteTask(db: Db, taskId: number, opts: ForceOption = {}): void {
  db.transaction(() => {
    getTask(db, taskId);
    // The schema also enforces this (ON DELETE RESTRICT); checking first gives a clear error.
    const children = db
      .prepare("SELECT count(*) AS n FROM tasks WHERE parent_task_id = ?")
      .get(taskId) as { n: number };
    if (children.n > 0) {
      throw new TamError(
        "HAS_CHILDREN",
        `task ${taskId} has ${children.n} child task(s)`,
        "delete its children first, or archive this task instead",
      );
    }
    const live = getActiveSession(db, taskId);
    if (live && !opts.force) {
      throw new TamError(
        "CONFLICT",
        `task ${taskId} has a live session (${live.id}, ${live.status})`,
        "stop the session first, or pass --force",
      );
    }
    db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
  }).immediate();
  // its leases went with it (ON DELETE CASCADE): whoever waited on them can write now
  try {
    wakeWaiting(db, "released");
  } catch {
    // best effort: waiting agents are also told on their next Stop or retry
  }
}

/** Choose the coding agent a task runs (the next session uses it; the record carries over). */
export function setTaskAgent(db: Db, taskId: number, agent: string): Task {
  if (!(AGENT_NAMES as readonly string[]).includes(agent)) {
    throw new TamError(
      "INVALID_INPUT",
      `unknown agent: ${agent}`,
      `use one of: ${AGENT_NAMES.join(", ")}`,
    );
  }
  getTask(db, taskId);
  return toTask(
    db
      .prepare(`UPDATE tasks SET agent = ?, updated_at = ${NOW} WHERE id = ? RETURNING *`)
      .get(agent, taskId) as TaskRow,
  );
}
