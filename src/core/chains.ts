// Task chains: "start #7 after #5". A waiting task starts its own agent once every task
// it waits for has finished (closed, or handed back a completed result), and its brief
// opens with those results. Delegated subtasks can wait on siblings; they then branch
// from the finished sibling's commit, so the work builds on it.
import type { Db } from "./db";
import { TamError } from "./errors";
import { flowKickoff, undoKickoff } from "./flows";
import { listHandoffsFrom } from "./handoffs";
import { launchSession, mainRepoRoot } from "./launch";
import { NOW } from "./sql";
import { getTask } from "./tasks";
import type { Handoff, Task } from "./types";
import { createWorktree } from "./worktree";

export interface Dependency {
  task: Pick<Task, "id" | "title" | "lifecycle">;
  /** Finished: closed, or handed back a completed result. */
  done: boolean;
  /** Its latest completed handoff, if it sent one. */
  handoff: Handoff | null;
}

const afterIds = (db: Db, taskId: number): number[] =>
  (
    db.prepare("SELECT after_task_id FROM task_deps WHERE task_id = ?").all(taskId) as {
      after_task_id: number;
    }[]
  ).map((r) => r.after_task_id);

/**
 * Make `taskId` wait for `afterId`. Refuses cycles. `worktree`: when it starts, give it
 * its own worktree branched from what `afterId` handed back (delegated subtasks).
 */
export function addDependency(
  db: Db,
  taskId: number,
  afterId: number,
  opts: { worktree?: boolean } = {},
): void {
  db.transaction(() => {
    const task = getTask(db, taskId);
    getTask(db, afterId);
    if (taskId === afterId) throw new TamError("INVALID_INPUT", "a task can't wait for itself");
    if (task.lifecycle !== "open") {
      throw new TamError("NOT_OPEN", `task #${taskId} is ${task.lifecycle}`);
    }
    // afterId (transitively) waiting for taskId would deadlock both
    const seen = new Set<number>();
    const stack = [afterId];
    while (stack.length) {
      const id = stack.pop() as number;
      if (id === taskId) {
        throw new TamError(
          "CONFLICT",
          `#${afterId} already waits for #${taskId}; that would be a loop`,
        );
      }
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...afterIds(db, id));
    }
    db.prepare(
      "INSERT OR IGNORE INTO task_deps (task_id, after_task_id, worktree) VALUES (?, ?, ?)",
    ).run(taskId, afterId, opts.worktree ? 1 : 0);
  }).immediate();
}

/** Stop `taskId` waiting (for `afterId`, or for anything). */
export function removeDependencies(db: Db, taskId: number, afterId?: number): number {
  getTask(db, taskId);
  const r =
    afterId === undefined
      ? db.prepare("DELETE FROM task_deps WHERE task_id = ?").run(taskId)
      : db
          .prepare("DELETE FROM task_deps WHERE task_id = ? AND after_task_id = ?")
          .run(taskId, afterId);
  return r.changes;
}

export function dependenciesOf(db: Db, taskId: number): Dependency[] {
  return afterIds(db, taskId).map((id) => {
    const t = getTask(db, id);
    const handoff =
      listHandoffsFrom(db, id)
        .filter((h) => h.outcome === "completed")
        .at(-1) ?? null;
    return {
      task: { id: t.id, title: t.title, lifecycle: t.lifecycle },
      done: t.lifecycle === "closed" || handoff !== null,
      handoff,
    };
  });
}

const UNMET = `
  SELECT d.task_id, d.after_task_id FROM task_deps d JOIN tasks a ON a.id = d.after_task_id
  WHERE d.fired_at IS NULL AND a.lifecycle != 'closed'
    AND NOT EXISTS (SELECT 1 FROM handoffs h
                    WHERE h.child_task_id = a.id AND h.outcome = 'completed')`;

/** For every task still waiting, the tasks it waits for that haven't finished. */
export function unmetDependencies(db: Db): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const r of db.prepare(UNMET).all() as { task_id: number; after_task_id: number }[]) {
    out.set(r.task_id, [...(out.get(r.task_id) ?? []), r.after_task_id]);
  }
  return out;
}

/** Open tasks with no running agent whose dependencies have all finished. */
export function readyTasks(db: Db): number[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT d.task_id FROM task_deps d JOIN tasks t ON t.id = d.task_id
         WHERE d.fired_at IS NULL AND t.lifecycle = 'open'
           AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.task_id = t.id AND s.status != 'stopped')
           AND d.task_id NOT IN (SELECT task_id FROM (${UNMET}))
         ORDER BY d.task_id`,
      )
      .all() as { task_id: number }[]
  ).map((r) => r.task_id);
}

export const chainKickoff = (task: Task, deps: Dependency[]) => {
  const after = deps.map((d) => `#${d.task.id} "${d.task.title}"`).join(", ");
  const finish =
    task.parentTaskId === null
      ? "save a checkpoint as you go."
      : "commit as you go, and call submit_handoff when done or blocked.";
  return `${after} finished, so your tandem task "${task.title}" can start now. What they produced is in the tandem task brief above (Started after); build on it. Your instructions are there too; ${finish}`;
};

/** The part of the kickoff a flow's first step needs (its own steps say when to hand off). */
export const chainContext = (deps: Dependency[]) =>
  `${deps.map((d) => `#${d.task.id} "${d.task.title}"`).join(", ")} finished; what they produced is in the brief (Started after). Build on it.`;

export interface ChainStart {
  taskId: number;
  sessionId?: string;
  error?: string;
}

export interface StartReadyOptions {
  root: string;
  dbPath: string;
  /** Replaces launching an agent (tests). */
  launch?: (taskId: number, prompt: string) => string;
}

/**
 * Start every task whose wait is over. Safe to call from several processes at once: a
 * task is claimed (fired_at) before it starts, so it starts once. A failure to start is
 * reported, not thrown; the task stays open for `tandem open`.
 */
export function startReadyTasks(db: Db, opts: StartReadyOptions): ChainStart[] {
  const started: ChainStart[] = [];
  for (const taskId of readyTasks(db)) {
    const claimed = db
      .prepare(`UPDATE task_deps SET fired_at = ${NOW} WHERE task_id = ? AND fired_at IS NULL`)
      .run(taskId).changes;
    if (!claimed) continue; // another process got it first
    try {
      const deps = dependenciesOf(db, taskId);
      let task = getTask(db, taskId);
      const wantsWorktree = db
        .prepare("SELECT 1 FROM task_deps WHERE task_id = ? AND worktree = 1")
        .get(taskId);
      if (wantsWorktree && task.parentTaskId !== null && !task.worktreePath) {
        // a delegated subtask: branch from the newest finished sibling's commit
        const parent = getTask(db, task.parentTaskId);
        const base = deps
          .map((d) => d.handoff)
          .filter((h): h is Handoff => Boolean(h?.gitCommit))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .at(-1)?.gitCommit;
        createWorktree(db, taskId, {
          parentCwd: parent.worktreePath ?? opts.root,
          baseRef: base ?? undefined,
        });
        task = getTask(db, taskId);
      }
      const kickoff = chainKickoff(task, deps);
      const prompt = flowKickoff(db, task, kickoff, chainContext(deps));
      let sessionId: string;
      try {
        sessionId = opts.launch
          ? opts.launch(taskId, prompt)
          : launchSession(db, taskId, {
              root: opts.root,
              dbPath: opts.dbPath,
              initialPrompt: prompt,
            }).session.id;
      } catch (err) {
        undoKickoff(db, taskId);
        throw err;
      }
      started.push({ taskId, sessionId });
    } catch (err) {
      started.push({ taskId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return started;
}

/** startReadyTasks from a process that only knows its cwd; never throws. */
export function startReadyTasksFrom(db: Db, cwd: string, dbPath: string): ChainStart[] {
  try {
    if (readyTasks(db).length === 0) return [];
    return startReadyTasks(db, { root: mainRepoRoot(cwd), dbPath });
  } catch {
    return [];
  }
}
