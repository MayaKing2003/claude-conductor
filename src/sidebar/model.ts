// What the sidebar shows, loaded from the DB. Pure data; no tmux, no React.
import {
  type Badge,
  type Db,
  getActiveSession,
  getLatestCheckpoint,
  getLatestSession,
  listGoals,
  listHandoffs,
  listTasks,
  type SessionStatus,
  statusBadge,
  type Task,
  type TaskLifecycle,
} from "../core";

export interface GoalRow {
  kind: "goal";
  key: string;
  goalId: number;
  title: string;
  /** Done (closed) tasks and all non-archived tasks in the goal. */
  done: number;
  total: number;
}
export interface TaskRow {
  kind: "task";
  key: string;
  task: Task;
  depth: number;
  /** Tree connector drawn before the title, e.g. "", "├─ ", "│  └─ ". */
  guide: string;
  status: SessionStatus | null; // null: no live session
  sessionId: string | null;
  /** First next step from the task's latest checkpoint: what it will do next. */
  nextStep: string | null;
  /** How many sessions the task has had (running or ended). */
  sessionCount: number;
  /** When the live session started, or when the last one ended. */
  since: string | null;
  checkpointAt: string | null;
  /** Child handoffs the task's agent hasn't received yet. */
  unreadHandoffs: number;
}
export type Row = GoalRow | TaskRow;

export interface RowFilter {
  /** Include closed and archived tasks (default: open tasks only). */
  all?: boolean;
}

/** Goals with their tasks, children nested under parents, in display order. */
export function loadRows(db: Db, filter: RowFilter = {}): Row[] {
  const everything = listTasks(db, { lifecycles: ["open", "closed", "archived"] });
  const tasks = filter.all ? everything : everything.filter((t) => t.lifecycle === "open");
  const ids = new Set(tasks.map((t) => t.id));
  const rows: Row[] = [];
  const add = (t: Task, depth: number, lead: string, last: boolean) => {
    const live = getActiveSession(db, t.id);
    const latest = live ?? getLatestSession(db, t.id);
    const checkpoint = getLatestCheckpoint(db, t.id);
    const count = db.prepare("SELECT count(*) AS n FROM sessions WHERE task_id = ?").get(t.id) as {
      n: number;
    };
    rows.push({
      kind: "task",
      key: `t${t.id}`,
      task: t,
      depth,
      guide: depth === 0 ? "" : `${lead}${last ? "└─ " : "├─ "}`,
      status: live?.status ?? null,
      sessionId: live?.id ?? null,
      nextStep: checkpoint?.nextSteps[0] ?? null,
      sessionCount: count.n,
      since: live ? live.startedAt : (latest?.endedAt ?? null),
      checkpointAt: checkpoint?.createdAt ?? null,
      unreadHandoffs: listHandoffs(db, t.id, { unreadOnly: true }).length,
    });
    const kids = tasks.filter((x) => x.parentTaskId === t.id);
    const childLead = depth === 0 ? "" : `${lead}${last ? "   " : "│  "}`;
    for (const [i, c] of kids.entries()) add(c, depth + 1, childLead, i === kids.length - 1);
  };
  for (const g of listGoals(db)) {
    const inGoal = everything.filter((t) => t.goalId === g.id && t.lifecycle !== "archived");
    rows.push({
      kind: "goal",
      key: `g${g.id}`,
      goalId: g.id,
      title: g.title,
      done: inGoal.filter((t) => t.lifecycle === "closed").length,
      total: inGoal.length,
    });
    for (const t of tasks) {
      if (t.goalId === g.id && (t.parentTaskId === null || !ids.has(t.parentTaskId))) {
        add(t, 0, "", true);
      }
    }
  }
  return rows;
}

export type { Badge };

/** How a task's state is shown (see `statusBadge`). */
export function badge(status: SessionStatus | null, lifecycle: TaskLifecycle = "open"): Badge {
  return statusBadge(status, lifecycle);
}
