// What the sidebar shows, loaded from the DB. Pure data; no tmux, no React.
import {
  type Badge,
  type Db,
  latestRuns,
  latestSteps,
  listGoals,
  listSessions,
  listTasks,
  type RunStatus,
  type SessionStatus,
  statusBadge,
  type Task,
  type TaskLifecycle,
  unmetDependencies,
  unseenCounts,
  writeWaits,
} from "../core";
import { readSettings } from "../core/config";
import { type FlowRun, formatRunLine } from "../core/flows";
import { parseJsonArray } from "../core/sql";
import type { Step, StepStatus } from "../core/steps";
import type { Verdict } from "../core/verify";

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
  /** When the live session entered its current status. */
  statusSince: string | null;
  checkpointAt: string | null;
  /** tam's last re-run of the latest checkpoint's verification commands. */
  verdict: Verdict | null;
  /** Child handoffs the task's agent hasn't received yet. */
  unreadHandoffs: number;
  /** Events (checkpoints, handoffs, ended sessions…) since the user last looked. */
  unseen: number;
  /** Unfinished tasks this one waits for before starting by itself (a chain). */
  waitsFor: number[];
  /** A subtask whose latest handoff is a completed result, with no agent running: land it. */
  readyToLand: boolean;
  /** The task's latest skill step (running, or how the last one ended). */
  step?: Step | null;
  /** The task's latest flow run: `plan ✓ write ● test · deploy`, its status and why. */
  flow?: { name: string; line: string; status: RunStatus; reason: string | null } | null;
  /** Why its agent can't write right now ("waiting for src/x.ts (#7)"), if it was told. */
  writeWait?: string | null;
  /** The live session's context use (percent before Claude would compact) and rollover state. */
  context?: { pct: number; rollover: string | null; at: number | false } | null;
}
export type Row = GoalRow | TaskRow;

export interface RowFilter {
  /** Include closed and archived tasks (default: open tasks only). */
  all?: boolean;
}

interface TaskStats {
  sessions: number;
  lastEnded: string | null;
}

/** The status of each flow run's latest step, keyed by run id, in one query. */
function lastRunSteps(db: Db): Map<number, StepStatus> {
  const rows = db
    .prepare(
      `SELECT run_id, status FROM steps
       WHERE id IN (SELECT max(id) FROM steps WHERE run_id IS NOT NULL GROUP BY run_id)`,
    )
    .all() as { run_id: number; status: StepStatus }[];
  return new Map(rows.map((r) => [r.run_id, r.status]));
}

/** `runLine` from core/flows, from an already-loaded last step instead of a query per run. */
export const flowLine = formatRunLine;

function flowOf(run: FlowRun | undefined, last: Map<number, StepStatus>): TaskRow["flow"] {
  if (!run || run.status === "stopped") return null;
  return {
    name: run.name,
    line: flowLine(run, last.get(run.id)),
    status: run.status,
    reason: run.reason,
  };
}

/**
 * Goals with their tasks, children nested under parents, in display order. Runs a fixed
 * number of queries however many tasks there are (the sidebar calls this on every change).
 */
export function loadRows(db: Db, filter: RowFilter = {}): Row[] {
  const everything = listTasks(db, { lifecycles: ["open", "closed", "archived"] });
  const tasks = filter.all ? everything : everything.filter((t) => t.lifecycle === "open");
  const live = new Map(listSessions(db, { live: true }).map((s) => [s.taskId, s]));
  const stats = new Map(
    (
      db
        .prepare(
          "SELECT task_id, count(*) AS n, max(ended_at) AS last_ended FROM sessions GROUP BY task_id",
        )
        .all() as { task_id: number; n: number; last_ended: string | null }[]
    ).map((r): [number, TaskStats] => [r.task_id, { sessions: r.n, lastEnded: r.last_ended }]),
  );
  const checkpoints = new Map(
    (
      db
        .prepare(
          `SELECT c.task_id, c.next_steps, c.created_at,
             (SELECT v.verdict FROM verifications v WHERE v.checkpoint_id = c.id
              ORDER BY v.id DESC LIMIT 1) AS verdict
           FROM checkpoints c
           WHERE c.id IN (SELECT max(id) FROM checkpoints GROUP BY task_id)`,
        )
        .all() as {
        task_id: number;
        next_steps: string;
        created_at: string;
        verdict: Verdict | null;
      }[]
    ).map((r) => [
      r.task_id,
      { next: parseJsonArray(r.next_steps)[0] ?? null, at: r.created_at, verdict: r.verdict },
    ]),
  );
  const unread = new Map(
    (
      db
        .prepare(
          "SELECT parent_task_id, count(*) AS n FROM handoffs WHERE delivered_at IS NULL GROUP BY parent_task_id",
        )
        .all() as { parent_task_id: number; n: number }[]
    ).map((r) => [r.parent_task_id, r.n]),
  );
  const children = new Map<number, Task[]>();
  for (const t of tasks) {
    if (t.parentTaskId === null) continue;
    const list = children.get(t.parentTaskId) ?? [];
    list.push(t);
    children.set(t.parentTaskId, list);
  }

  const unseen = unseenCounts(db);
  const steps = latestSteps(db);
  const runs = latestRuns(db);
  const runSteps = lastRunSteps(db);
  const writeBlocks = writeWaits(db);
  const rolloverAt = readSettings().rollover;
  const context = new Map(
    (
      db
        .prepare(
          "SELECT id, context_pct, rollover FROM sessions WHERE status <> 'stopped' AND context_pct IS NOT NULL",
        )
        .all() as { id: string; context_pct: number; rollover: string | null }[]
    ).map((r) => [r.id, { pct: r.context_pct, rollover: r.rollover, at: rolloverAt }]),
  );
  const waits = unmetDependencies(db);
  const landable = new Set(
    (
      db
        .prepare(
          `SELECT h.child_task_id FROM handoffs h
           WHERE h.id IN (SELECT max(id) FROM handoffs GROUP BY child_task_id)
             AND h.outcome = 'completed'`,
        )
        .all() as { child_task_id: number }[]
    ).map((r) => r.child_task_id),
  );
  const ids = new Set(tasks.map((t) => t.id));
  const rows: Row[] = [];
  const add = (t: Task, depth: number, lead: string, last: boolean) => {
    const s = live.get(t.id);
    const st = stats.get(t.id);
    const cp = checkpoints.get(t.id);
    rows.push({
      kind: "task",
      key: `t${t.id}`,
      task: t,
      depth,
      guide: depth === 0 ? "" : `${lead}${last ? "└─ " : "├─ "}`,
      status: s?.status ?? null,
      sessionId: s?.id ?? null,
      nextStep: cp?.next ?? null,
      sessionCount: st?.sessions ?? 0,
      since: s ? s.startedAt : (st?.lastEnded ?? null),
      statusSince: s ? s.statusChangedAt : null,
      checkpointAt: cp?.at ?? null,
      verdict: cp?.verdict ?? null,
      unreadHandoffs: unread.get(t.id) ?? 0,
      unseen: unseen.get(t.id) ?? 0,
      waitsFor: waits.get(t.id) ?? [],
      readyToLand: landable.has(t.id) && !s && t.lifecycle === "open" && t.branch !== null,
      step: steps.get(t.id) ?? null,
      flow: flowOf(runs.get(t.id), runSteps),
      writeWait: writeBlocks.get(t.id)?.startsWith("ready:")
        ? null
        : (writeBlocks.get(t.id) ?? null),
      context: s ? (context.get(s.id) ?? null) : null,
    });
    const kids = children.get(t.id) ?? [];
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

export type InboxReason = "needs-you" | "checks-fail" | "land" | "news";
export interface InboxItem {
  row: TaskRow;
  reason: InboxReason;
}

/**
 * Everything that wants the user, in the order to deal with it: agents waiting on you
 * (longest first), then checkpoints whose claims didn't hold, then subtasks ready to
 * land, then tasks with news since
 * you last looked (most news first). Open tasks only; each task appears once.
 */
export function inboxQueue(rows: Row[]): InboxItem[] {
  const open = rows.filter((r): r is TaskRow => r.kind === "task" && r.task.lifecycle === "open");
  const waiting = open
    .filter((r) => r.status === "waiting")
    .sort((a, b) => (a.statusSince ?? "").localeCompare(b.statusSince ?? ""));
  const rest = open.filter((r) => r.status !== "waiting");
  const failing = rest.filter((r) => r.verdict === "contradicted");
  const land = rest.filter((r) => r.verdict !== "contradicted" && r.readyToLand);
  const news = rest
    .filter((r) => r.verdict !== "contradicted" && !r.readyToLand && r.unseen > 0)
    .sort((a, b) => b.unseen - a.unseen);
  return [
    ...waiting.map((row) => ({ row, reason: "needs-you" as const })),
    ...failing.map((row) => ({ row, reason: "checks-fail" as const })),
    ...land.map((row) => ({ row, reason: "land" as const })),
    ...news.map((row) => ({ row, reason: "news" as const })),
  ];
}

/**
 * `loadRows` behind a change check, for polling. PRAGMA data_version only moves when
 * another connection (hooks, CLI, MCP servers) commits, so rows are reloaded only then,
 * after `invalidate()` (this connection's own writes), or once `maxAgeMs` has passed (to
 * keep durations current). Unchanged results are the same array, so React skips the
 * re-render.
 */
export function createRowCache(db: Db, maxAgeMs: number, now: () => number = Date.now) {
  let cache: { filter: string; version: number; at: number; rows: Row[] } | undefined;
  let dirty = true;
  return {
    load(filter: RowFilter = {}): Row[] {
      const key = JSON.stringify(filter);
      const version = db.pragma("data_version", { simple: true }) as number;
      const fresh =
        cache &&
        !dirty &&
        cache.filter === key &&
        cache.version === version &&
        now() - cache.at < maxAgeMs;
      if (fresh && cache) return cache.rows;
      dirty = false;
      cache = { filter: key, version, at: now(), rows: loadRows(db, filter) };
      return cache.rows;
    },
    invalidate(): void {
      dirty = true;
    },
  };
}

export type { Badge };

/** How a task's state is shown (see `statusBadge`). */
export function badge(status: SessionStatus | null, lifecycle: TaskLifecycle = "open"): Badge {
  return statusBadge(status, lifecycle);
}
