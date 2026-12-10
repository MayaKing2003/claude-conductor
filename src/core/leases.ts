// Write leases: subtasks never change the same part of a file at once, and a parent
// doesn't write while its subtasks' work is unmerged.
//
// A subtask's first write to a chunk of a file (PreToolUse on Edit/Write/MultiEdit/
// NotebookEdit; chunks in chunks.ts) queues a lease on it. A lease may write once no other
// task holds a conflicting one or asked for one earlier: first come, first served.
// Leases last until the subtask's work lands in its parent (or it closes, hands back
// without finishing, or `baton unlock`), so the next writer starts from merged code.
// While any of a task's subtasks holds or waits for a lease, the task's own writes are
// denied. Denied agents are remembered in write_waits and woken when the way is clear.
import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { chunksConflict, WHOLE_FILE } from "./chunks";
import type { Db } from "./db";
import { git } from "./git";
import { getActiveSession } from "./sessions";
import { NOW } from "./sql";
import { typeLine } from "./steps";
import { getTask } from "./tasks";
import { livePaneIds } from "./tmux";
import type { Task } from "./types";

export const WRITE_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;

export interface Lease {
  id: number;
  taskId: number;
  path: string;
  /** `decl:<name>`, `imports`, or `*` (the whole file). */
  chunk: string;
  requestedAt: string;
  grantedAt: string | null;
  releasedAt: string | null;
}

interface LeaseRow {
  id: number;
  task_id: number;
  path: string;
  chunk: string;
  requested_at: string;
  granted_at: string | null;
  released_at: string | null;
}

const toLease = (r: LeaseRow): Lease => ({
  id: r.id,
  taskId: r.task_id,
  path: r.path,
  chunk: r.chunk,
  requestedAt: r.requested_at,
  grantedAt: r.granted_at,
  releasedAt: r.released_at,
});

/**
 * The repo-relative file a tool call writes, or nothing: not a write tool, outside the
 * checkout, or under `.tam/` (Baton's own run reports).
 */
export function writeTarget(
  toolName: string | undefined,
  toolInput: unknown,
  cwd: string,
): string | undefined {
  if (!toolName || !(WRITE_TOOLS as readonly string[]).includes(toolName)) return undefined;
  const input = (toolInput ?? {}) as { file_path?: unknown; notebook_path?: unknown };
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== "string" || !file) return undefined;
  const rel = relative(cwd, isAbsolute(file) ? file : resolve(cwd, file))
    .split("\\")
    .join("/");
  if (!rel || rel.startsWith("../") || rel === ".." || isAbsolute(rel)) return undefined;
  if (rel === ".tam" || rel.startsWith(".tam/")) return undefined;
  return rel;
}

/** Unreleased leases, oldest first (optionally for one file or one task). */
export function activeLeases(db: Db, filter: { path?: string; taskId?: number } = {}): Lease[] {
  const where = ["released_at IS NULL"];
  const args: unknown[] = [];
  if (filter.path !== undefined) {
    where.push("path = ?");
    args.push(filter.path);
  }
  if (filter.taskId !== undefined) {
    where.push("task_id = ?");
    args.push(filter.taskId);
  }
  return (
    db
      .prepare(`SELECT * FROM leases WHERE ${where.join(" AND ")} ORDER BY id`)
      .all(...args) as LeaseRow[]
  ).map(toLease);
}

/** Every lease the task ever took (paths), released or not. */
export function leasedPaths(db: Db, taskId: number): Set<string> {
  return new Set(
    (
      db.prepare("SELECT DISTINCT path FROM leases WHERE task_id = ?").all(taskId) as {
        path: string;
      }[]
    ).map((r) => r.path),
  );
}

/** Subtasks of `taskId` that hold or wait for a lease, with their files. */
function writingChildren(db: Db, taskId: number): { task: Task; paths: string[] }[] {
  const rows = db
    .prepare(
      `SELECT l.task_id, l.path FROM leases l JOIN tasks t ON t.id = l.task_id
       WHERE t.parent_task_id = ? AND l.released_at IS NULL ORDER BY l.id`,
    )
    .all(taskId) as { task_id: number; path: string }[];
  const byTask = new Map<number, Set<string>>();
  for (const r of rows) byTask.set(r.task_id, (byTask.get(r.task_id) ?? new Set()).add(r.path));
  return [...byTask].map(([id, paths]) => ({ task: getTask(db, id), paths: [...paths] }));
}

const fileList = (paths: string[]) =>
  paths.length <= 3
    ? paths.join(", ")
    : `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more`;

export type WriteDecision = { allow: true } | { allow: false; reason: string; label: string };

function setWait(db: Db, taskId: number, label: string): void {
  db.prepare(
    `INSERT INTO write_waits (task_id, label) VALUES (?, ?)
     ON CONFLICT (task_id) DO UPDATE SET label = excluded.label`,
  ).run(taskId, label);
}

/** "foo in src/x.ts", "the imports of src/x.ts", or "src/x.ts". */
export function chunkLabel(path: string, chunk: string): string {
  if (chunk === WHOLE_FILE) return path;
  if (chunk === "imports") return `the imports of ${path}`;
  return `${chunk.replace(/^decl:/, "")} in ${path}`;
}

/**
 * The other task's lease that `lease` must wait for, if any: a conflicting lease that is
 * granted, or was asked for earlier. Two exceptions keep tasks from waiting on each other
 * forever: an earlier request that itself waits for one of our granted leases doesn't
 * count, and when two tasks each hold part of the file and want the other's, the older
 * request goes first (the landing merge sorts out the rest).
 */
function leaseBlocker(db: Db, lease: Lease): Lease | undefined {
  const line = activeLeases(db, { path: lease.path });
  const mine = line.filter((l) => l.taskId === lease.taskId && l.grantedAt !== null);
  const waitsForMine = (l: Lease) =>
    l.grantedAt === null && mine.some((m) => chunksConflict(m.chunk, l.chunk));
  return line.find((other) => {
    if (other.taskId === lease.taskId || !chunksConflict(other.chunk, lease.chunk)) return false;
    if (other.grantedAt === null) return other.id < lease.id && !waitsForMine(other);
    // granted: a deadlock if the holder waits for us; the older request wins
    const theirWait = line.find((l) => l.taskId === other.taskId && waitsForMine(l));
    return !(theirWait && lease.id < theirWait.id);
  });
}

/** What stops `task` from writing (`lease`, if given) right now, without changing anything. */
function blocker(db: Db, task: Task, lease?: Lease): { reason: string; label: string } | undefined {
  const kids = writingChildren(db, task.id);
  if (kids.length) {
    const who = kids.map((k) => `#${k.task.id} ("${k.task.title}")`).join(", ");
    const ids = kids.map((k) => `#${k.task.id}`).join(", ");
    return {
      label: `writes paused until ${ids} land${kids.length === 1 ? "s" : ""}`,
      reason: `[baton] Your writes are paused: your subtask ${who} is changing ${fileList(kids.flatMap((k) => k.paths))}. You can keep reading, planning, and talking with the user. When its work is merged into your checkout, Baton tells you and you can write again (starting from the merged code).`,
    };
  }
  if (!lease || task.parentTaskId === null || !task.worktreePath) return undefined;
  const first = leaseBlocker(db, lease);
  if (!first) return undefined;
  const holder = getTask(db, first.taskId);
  const what = chunkLabel(lease.path, lease.chunk);
  const theirs = chunkLabel(first.path, first.chunk);
  const ahead = activeLeases(db, { path: lease.path }).filter(
    (l) => l.taskId !== task.id && l.id < lease.id && chunksConflict(l.chunk, lease.chunk),
  ).length;
  return {
    label: `waiting for ${what} (#${holder.id})`,
    reason: `[baton] You can't change ${what} yet: #${holder.id} ("${holder.title}") ${first.grantedAt ? "is changing" : "asked first for"} ${theirs} until its work lands.${ahead > 1 ? ` ${ahead} tasks are ahead of you.` : ""} Work on other code meanwhile (other functions in this file are fine if they're free), or finish what you can and end your turn. Baton tells you when it's your turn, with #${holder.id}'s changes merged into your branch.`,
  };
}

/**
 * PreToolUse: may `task` write `chunk` of `path`? Queues (and grants) the task's lease on
 * it when it is a subtask. One immediate transaction, so two writers never both get it.
 */
export function checkWrite(
  db: Db,
  taskId: number,
  path: string,
  chunk: string = WHOLE_FILE,
): WriteDecision {
  return db
    .transaction((): WriteDecision => {
      const task = getTask(db, taskId);
      const isChild = task.parentTaskId !== null && task.worktreePath !== null;
      if (!isChild) {
        const b = blocker(db, task);
        if (!b) return { allow: true };
        setWait(db, taskId, b.label);
        return { allow: false, ...b };
      }
      const held = activeLeases(db, { taskId, path });
      // holding the whole file covers every chunk of it
      if (held.some((l) => l.chunk === WHOLE_FILE && l.grantedAt !== null)) return { allow: true };
      if (!held.some((l) => l.chunk === chunk)) {
        db.prepare("INSERT INTO leases (task_id, path, chunk) VALUES (?, ?, ?)").run(
          taskId,
          path,
          chunk,
        );
      }
      const lease = activeLeases(db, { taskId, path }).find((l) => l.chunk === chunk) as Lease;
      const b = blocker(db, task, lease);
      if (b) {
        setWait(db, taskId, b.label);
        return { allow: false, ...b };
      }
      db.prepare(`UPDATE leases SET granted_at = ${NOW} WHERE id = ? AND granted_at IS NULL`).run(
        lease.id,
      );
      return { allow: true };
    })
    .immediate();
}

/** Release the task's leases. Returns the files freed. */
export function releaseLeases(db: Db, taskId: number): string[] {
  const freed = [...new Set(activeLeases(db, { taskId }).map((l) => l.path))];
  db.prepare(
    `UPDATE leases SET released_at = ${NOW} WHERE task_id = ? AND released_at IS NULL`,
  ).run(taskId);
  return freed;
}

/** `baton show` / sidebar: why the task can't write, if it was told to wait. */
export function writeWaits(db: Db): Map<number, string> {
  const rows = db.prepare("SELECT task_id, label FROM write_waits").all() as {
    task_id: number;
    label: string;
  }[];
  return new Map(rows.map((r) => [r.task_id, r.label]));
}

/** Whether a task that was told to wait can write again. */
function unblocked(db: Db, taskId: number): boolean {
  const task = getTask(db, taskId);
  if (task.lifecycle !== "open") return true;
  if (blocker(db, task)) return false;
  // a subtask waiting in line: every chunk it asked for must be its turn now
  return activeLeases(db, { taskId }).every((l) => l.grantedAt !== null || !blocker(db, task, l));
}

export interface Wake {
  taskId: number;
  /** For subtasks: whether the parent's new code was merged into its worktree. */
  merged?: boolean;
  /** "typed" into an idle agent, or "on-stop": told when its current turn ends. */
  how: "typed" | "on-stop" | "none";
}

/** Merge the parent's checkout into a subtask's worktree, so it builds on landed work. */
function refreshFromParent(db: Db, task: Task, root: string): boolean {
  if (task.parentTaskId === null || !task.worktreePath) return false;
  const parent = getTask(db, task.parentTaskId);
  try {
    const head = git(parent.worktreePath ?? root, "rev-parse", "HEAD");
    execFileSync("git", ["merge", "--no-edit", head], {
      cwd: task.worktreePath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch {
    try {
      execFileSync("git", ["merge", "--abort"], { cwd: task.worktreePath, stdio: "ignore" });
    } catch {
      // nothing to abort
    }
    return false;
  }
}

function wakeText(db: Db, taskId: number, merged: boolean | undefined): string {
  const task = getTask(db, taskId);
  if (merged === undefined) {
    return "[baton] Your subtasks' work is merged into your checkout; you can write again. Check what changed (git log) before you continue.";
  }
  return merged
    ? "[baton] It's your turn: the files you waited for are free, and the work that landed is merged into your branch. Continue where you left off."
    : `[baton] It's your turn: the files you waited for are free. Merge the landed work first (git merge ${task.parentTaskId !== null ? "<your parent's branch>" : "HEAD"}), then continue.`;
}

/**
 * After leases were released: wake every waiting task that can write again. Subtasks
 * first get the parent's new code. Idle agents get one typed line; busy ones are told
 * when their turn ends (Stop hook, `wakeOnStop`).
 */
export function wakeWaiting(db: Db, root: string): Wake[] {
  const waiting = (
    db.prepare("SELECT task_id FROM write_waits ORDER BY since").all() as {
      task_id: number;
    }[]
  ).map((r) => r.task_id);
  const out: Wake[] = [];
  for (const taskId of waiting) {
    if (!unblocked(db, taskId)) continue;
    const task = getTask(db, taskId);
    const merged =
      task.parentTaskId !== null && task.worktreePath
        ? refreshFromParent(db, task, root)
        : undefined;
    db.prepare("UPDATE write_waits SET label = ? WHERE task_id = ?").run(
      `ready:${merged === undefined ? "" : merged ? "merged" : "unmerged"}`,
      taskId,
    );
    const session = getActiveSession(db, taskId);
    let how: Wake["how"] = "none";
    if (session?.tmuxPane && livePaneIds().has(session.tmuxPane)) {
      if (session.status === "idle") {
        try {
          typeLine(session.tmuxPane, wakeText(db, taskId, merged));
          db.prepare("DELETE FROM write_waits WHERE task_id = ?").run(taskId);
          how = "typed";
        } catch {
          how = "on-stop";
        }
      } else how = "on-stop";
    } else {
      db.prepare("DELETE FROM write_waits WHERE task_id = ?").run(taskId);
    }
    out.push({ taskId, merged, how });
  }
  return out;
}

/** Stop hook: the wake-up line for a task whose wait ended while it was busy. */
export function wakeOnStop(db: Db, taskId: number): string | undefined {
  const row = db.prepare("SELECT label FROM write_waits WHERE task_id = ?").get(taskId) as
    | { label: string }
    | undefined;
  if (!row?.label.startsWith("ready:")) return undefined;
  db.prepare("DELETE FROM write_waits WHERE task_id = ?").run(taskId);
  const state = row.label.slice("ready:".length);
  return wakeText(db, taskId, state === "" ? undefined : state === "merged");
}

/** Files a subtask changed without a lease that another task holds now (shell writes). */
export function unleasedConflicts(db: Db, taskId: number, files: string[]): string[] {
  const mine = leasedPaths(db, taskId);
  const others = new Set(
    activeLeases(db)
      .filter((l) => l.taskId !== taskId)
      .map((l) => l.path),
  );
  return files.filter((f) => !mine.has(f) && others.has(f));
}
