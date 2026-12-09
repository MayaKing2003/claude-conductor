// What the sidebar shows, loaded from the DB. Pure data; no tmux, no React.
import {
  type Db,
  getActiveSession,
  getLatestCheckpoint,
  listGoals,
  listTasks,
  type SessionStatus,
  type Task,
  type TaskLifecycle,
} from "../core";

export interface GoalRow {
  kind: "goal";
  key: string;
  goalId: number;
  title: string;
}
export interface TaskRow {
  kind: "task";
  key: string;
  task: Task;
  depth: number;
  status: SessionStatus | null; // null: no live session
  sessionId: string | null;
  /** First next step from the task's latest checkpoint: what it will do next. */
  nextStep: string | null;
}
export type Row = GoalRow | TaskRow;

export interface RowFilter {
  /** Include closed and archived tasks (default: open tasks only). */
  all?: boolean;
}

/** Goals with their tasks, children nested under parents, in display order. */
export function loadRows(db: Db, filter: RowFilter = {}): Row[] {
  const tasks = listTasks(db, {
    lifecycles: filter.all ? ["open", "closed", "archived"] : ["open"],
  });
  const ids = new Set(tasks.map((t) => t.id));
  const rows: Row[] = [];
  const add = (t: Task, depth: number) => {
    const s = getActiveSession(db, t.id);
    rows.push({
      kind: "task",
      key: `t${t.id}`,
      task: t,
      depth,
      status: s?.status ?? null,
      sessionId: s?.id ?? null,
      nextStep: getLatestCheckpoint(db, t.id)?.nextSteps[0] ?? null,
    });
    for (const c of tasks.filter((x) => x.parentTaskId === t.id)) add(c, depth + 1);
  };
  for (const g of listGoals(db)) {
    rows.push({ kind: "goal", key: `g${g.id}`, goalId: g.id, title: g.title });
    for (const t of tasks) {
      if (t.goalId === g.id && (t.parentTaskId === null || !ids.has(t.parentTaskId))) add(t, 0);
    }
  }
  return rows;
}

export interface Badge {
  text: string;
  color: string;
}

/**
 * How a task's state is shown: its live session's status, or its lifecycle if it isn't
 * open. "waiting" is the one that needs the user.
 */
export function badge(status: SessionStatus | null, lifecycle: TaskLifecycle = "open"): Badge {
  if (lifecycle === "closed") return { text: "✓ closed", color: "gray" };
  if (lifecycle === "archived") return { text: "▪ archived", color: "gray" };
  switch (status) {
    case "waiting":
      return { text: "! needs you", color: "red" };
    case "working":
      return { text: "● working", color: "green" };
    case "idle":
      return { text: "○ idle", color: "yellow" };
    case "starting":
      return { text: "… starting", color: "cyan" };
    case "unknown":
      return { text: "? unknown", color: "gray" };
    default:
      return { text: "· no session", color: "gray" };
  }
}
