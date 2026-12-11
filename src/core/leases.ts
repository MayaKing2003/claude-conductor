// Write leases: subtasks never change the same part of a file at once, and a parent
// doesn't write while its subtasks' work is unmerged.
//
// A subtask's first write to a chunk of a file (PreToolUse on Edit/Write/MultiEdit/
// NotebookEdit; chunks in chunks.ts) queues a lease on it. A lease may write once no other
// task holds a conflicting one or asked for one earlier: first come, first served.
// Leases last until the subtask's work lands in its parent (or it closes, hands back
// without finishing, or `tandem unlock`), so the next writer starts from merged code.
// While any of a task's subtasks holds or waits for a lease, the task's own writes are
// denied. Denied agents are remembered in write_waits and woken when the way is clear.
//
// Tasks that wait for each other in a loop (across any files, any number of tasks) would
// wait forever, so the loop's oldest waiting request goes first and is woken at once. Each
// subtask writes in its own worktree, and landing sends real conflicts back to it.
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { chunksConflict, splitChunk, WHOLE_FILE } from "./chunks";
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
  /** `decl:<name>`, `imports`, several of those joined by commas, or `*` (the whole file). */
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
 * checkout, or under `.tam/` (Tandem's own run reports).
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

/** "foo in src/x.ts", "the imports and foo in src/x.ts", or "src/x.ts". */
export function chunkLabel(path: string, chunk: string): string {
  if (chunk === WHOLE_FILE) return path;
  const names = splitChunk(chunk).map((c) =>
    c === "imports" ? "the imports" : c.replace(/^decl:/, ""),
  );
  const list =
    names.length === 1
      ? (names[0] as string)
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1) as string}`;
  return list === "the imports" ? `the imports of ${path}` : `${list} in ${path}`;
}

// ---- who waits for whom ----

interface WaitGraph {
  /** Active leases, oldest first. */
  leases: Lease[];
  /** For each waiting lease (by id): the other tasks' leases it waits for, oldest first. */
  blockers: Map<number, Lease[]>;
  /** Task → the tasks it waits for. */
  edges: Map<number, Set<number>>;
}

function edgesOf(blockers: Map<number, Lease[]>, byId: Map<number, Lease>) {
  const edges = new Map<number, Set<number>>();
  for (const [id, bs] of blockers) {
    const from = (byId.get(id) as Lease).taskId;
    for (const o of bs) edges.set(from, (edges.get(from) ?? new Set()).add(o.taskId));
  }
  return edges;
}

function reaches(edges: Map<number, Set<number>>, from: number, to: number): boolean {
  const seen = new Set([from]);
  const todo = [from];
  for (let t = todo.pop(); t !== undefined; t = todo.pop()) {
    for (const u of edges.get(t) ?? []) {
      if (u === to) return true;
      if (!seen.has(u)) {
        seen.add(u);
        todo.push(u);
      }
    }
  }
  return false;
}

/**
 * A waiting lease waits for other tasks' conflicting leases that are granted or were asked
 * for earlier, except an earlier request that itself waits (however indirectly) for us:
 * that one would wait for us while we wait for it, and granting ours overlaps nothing.
 */
function waitGraph(db: Db): WaitGraph {
  const leases = activeLeases(db);
  const byId = new Map(leases.map((l) => [l.id, l]));
  // a task never waits on its own ancestor's or descendant's lease: the ancestor's writes
  // are paused while the subtask writes, and the subtask's work lands into it
  const parentOf = new Map(
    (
      db.prepare("SELECT id, parent_task_id FROM tasks").all() as {
        id: number;
        parent_task_id: number | null;
      }[]
    ).map((t) => [t.id, t.parent_task_id]),
  );
  const above = (a: number, b: number) => {
    for (let p = parentOf.get(a); p != null; p = parentOf.get(p)) if (p === b) return true;
    return false;
  };
  const lineage = (a: number, b: number) => above(a, b) || above(b, a);
  const raw = new Map(
    leases
      .filter((l) => l.grantedAt === null)
      .map((l) => [
        l.id,
        leases.filter(
          (o) =>
            o.taskId !== l.taskId &&
            !lineage(o.taskId, l.taskId) &&
            o.path === l.path &&
            chunksConflict(o.chunk, l.chunk) &&
            (o.grantedAt !== null || o.id < l.id),
        ),
      ]),
  );
  const rawEdges = edgesOf(raw, byId);
  const blockers = new Map(
    [...raw].map(([id, bs]) => {
      const mine = (byId.get(id) as Lease).taskId;
      return [id, bs.filter((o) => o.grantedAt !== null || !reaches(rawEdges, o.taskId, mine))];
    }),
  );
  return { leases, blockers, edges: edgesOf(blockers, byId) };
}

/**
 * When `lease` waits in a loop of tasks waiting for each other: the tasks in the loop, and
 * the request that goes first (the oldest one in the loop that waits only for tasks in it,
 * else the oldest).
 */
function deadlock(g: WaitGraph, lease: Lease): { loop: Set<number>; winner: Lease } | undefined {
  const me = lease.taskId;
  if (!(g.blockers.get(lease.id) ?? []).some((o) => reaches(g.edges, o.taskId, me))) {
    return undefined;
  }
  const loop = new Set([me]);
  for (const t of g.edges.keys())
    if (reaches(g.edges, me, t) && reaches(g.edges, t, me)) loop.add(t);
  const inLoop = g.leases.filter(
    (l) =>
      l.grantedAt === null &&
      loop.has(l.taskId) &&
      (g.blockers.get(l.id) ?? []).some((o) => loop.has(o.taskId)),
  );
  const winner =
    inLoop.find((l) => (g.blockers.get(l.id) ?? []).every((o) => loop.has(o.taskId))) ??
    (inLoop[0] as Lease);
  return { loop, winner };
}

/** The lease `lease` must wait for, if any. */
function leaseBlocker(g: WaitGraph, lease: Lease): Lease | undefined {
  const bs = g.blockers.get(lease.id) ?? [];
  if (!bs.length) return undefined;
  const d = deadlock(g, lease);
  // the loop's winner ignores the loop, but still waits for anyone outside it
  if (d?.winner.id === lease.id) return bs.find((o) => !d.loop.has(o.taskId));
  return bs[0];
}

interface Blocked {
  reason: string;
  label: string;
  /** A task in a wait loop this request closed, which goes first and should be told now. */
  wake?: number;
}

/** What stops `task` from writing (`lease`, if given) right now, without changing anything. */
function blocker(db: Db, task: Task, lease?: Lease, graph?: WaitGraph): Blocked | undefined {
  const kids = writingChildren(db, task.id);
  if (kids.length) {
    const who = kids.map((k) => `#${k.task.id} ("${k.task.title}")`).join(", ");
    const ids = kids.map((k) => `#${k.task.id}`).join(", ");
    return {
      label: `writes paused until ${ids} land${kids.length === 1 ? "s" : ""}`,
      reason: `[tandem] Your writes are paused: your subtask ${who} is changing ${fileList(kids.flatMap((k) => k.paths))}. You can keep reading, planning, and talking with the user. When its work is merged into your checkout, Tandem tells you and you can write again (starting from the merged code).`,
    };
  }
  if (!lease || task.parentTaskId === null || !task.worktreePath) return undefined;
  const g = graph ?? waitGraph(db);
  const first = leaseBlocker(g, lease);
  if (!first) return undefined;
  const winner = deadlock(g, lease)?.winner;
  const holder = getTask(db, first.taskId);
  const what = chunkLabel(lease.path, lease.chunk);
  const theirs = chunkLabel(first.path, first.chunk);
  const ahead = g.leases.filter(
    (l) =>
      l.taskId !== task.id &&
      l.path === lease.path &&
      l.id < lease.id &&
      chunksConflict(l.chunk, lease.chunk),
  ).length;
  return {
    label: `waiting for ${what} (#${holder.id})`,
    reason: `[tandem] You can't change ${what} yet: #${holder.id} ("${holder.title}") ${first.grantedAt ? "is changing" : "asked first for"} ${theirs} until its work lands.${ahead > 1 ? ` ${ahead} tasks are ahead of you.` : ""} Work on other code meanwhile (other functions in this file are fine if they're free), or finish what you can and end your turn. Tandem tells you when it's your turn, with #${holder.id}'s changes merged into your branch.`,
    wake: winner && winner.taskId !== task.id ? winner.taskId : undefined,
  };
}

/** Whether a task that was told to wait can write again. */
function unblocked(db: Db, taskId: number): boolean {
  const task = getTask(db, taskId);
  if (task.lifecycle !== "open") return true;
  if (blocker(db, task)) return false;
  // a subtask waiting in line: every chunk it asked for must be its turn now
  const g = waitGraph(db);
  return g.leases.every(
    (l) => l.taskId !== taskId || l.grantedAt !== null || !blocker(db, task, l, g),
  );
}

/** A task that may write now isn't waiting: forget it, so no stale "your turn" follows. */
function clearWaitIfFree(db: Db, taskId: number): void {
  if (unblocked(db, taskId)) db.prepare("DELETE FROM write_waits WHERE task_id = ?").run(taskId);
}

/**
 * PreToolUse: may `task` write `chunk` of `path`? Queues (and grants) the task's lease on
 * it when it is a subtask. One immediate transaction, so two writers never both get it.
 * A denial that closes a wait loop wakes the loop's winner right away.
 */
export function checkWrite(
  db: Db,
  taskId: number,
  path: string,
  chunk: string = WHOLE_FILE,
): WriteDecision {
  const result = db
    .transaction((): { allow: true } | ({ allow: false } & Blocked) => {
      const task = getTask(db, taskId);
      const isChild = task.parentTaskId !== null && task.worktreePath !== null;
      if (!isChild) {
        const b = blocker(db, task);
        if (!b) {
          clearWaitIfFree(db, taskId);
          return { allow: true };
        }
        setWait(db, taskId, b.label);
        return { allow: false, ...b };
      }
      // a subtask with subtasks of its own is paused like any parent while they write
      const paused = blocker(db, task);
      if (paused) {
        setWait(db, taskId, paused.label);
        return { allow: false, ...paused };
      }
      const held = activeLeases(db, { taskId, path });
      // chunks it already holds (the whole file covers every chunk)
      const granted = new Set(
        held.filter((l) => l.grantedAt !== null).flatMap((l) => splitChunk(l.chunk)),
      );
      if (granted.has(WHOLE_FILE) || splitChunk(chunk).every((c) => granted.has(c))) {
        clearWaitIfFree(db, taskId);
        return { allow: true };
      }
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
      clearWaitIfFree(db, taskId);
      return { allow: true };
    })
    .immediate();
  if (result.allow) return result;
  if (result.wake !== undefined) {
    try {
      wakeWaiting(db, "turn", result.wake);
    } catch {
      // best effort: it also gets its turn when it retries
    }
  }
  return { allow: false, reason: result.reason, label: result.label };
}

/** Why waiting tasks may go on: work landed, claims ended without landing, or a wait loop broke. */
export type WakeReason = "landed" | "released" | "turn";

/**
 * Release the task's leases and wake whoever can write now. `reason`: "landed" when its
 * work was merged into its parent, else "released". Returns the files freed.
 */
export function releaseLeases(
  db: Db,
  taskId: number,
  reason: Exclude<WakeReason, "turn"> = "released",
): { freed: string[]; woke: Wake[] } {
  const freed = db
    .transaction(() => {
      const paths = [...new Set(activeLeases(db, { taskId }).map((l) => l.path))];
      db.prepare(
        `UPDATE leases SET released_at = ${NOW} WHERE task_id = ? AND released_at IS NULL`,
      ).run(taskId);
      return paths;
    })
    .immediate();
  let woke: Wake[] = [];
  if (freed.length) {
    try {
      woke = wakeWaiting(db, reason);
    } catch {
      // best effort: waiting agents are also told on their next Stop or retry
    }
  }
  return { freed, woke };
}

/** `tandem show` / sidebar: why the task can't write, if it was told to wait. */
export function writeWaits(db: Db): Map<number, string> {
  const rows = db.prepare("SELECT task_id, label FROM write_waits").all() as {
    task_id: number;
    label: string;
  }[];
  return new Map(rows.map((r) => [r.task_id, r.label]));
}

export interface Wake {
  taskId: number;
  reason: WakeReason;
  /** For subtasks: whether the parent's latest code was merged into its worktree. */
  merged?: boolean;
  /** "typed" into an idle agent, or "on-stop": told when its current turn ends. */
  how: "typed" | "on-stop" | "none";
  /** What it was (or will be) told. */
  text: string;
}

/** Merge the parent's checkout into a subtask's worktree, so it builds on landed work. */
function refreshFromParent(db: Db, task: Task): boolean {
  if (task.parentTaskId === null || !task.worktreePath) return false;
  const parent = getTask(db, task.parentTaskId);
  try {
    const into =
      parent.worktreePath ??
      dirname(git(task.worktreePath, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const head = git(into, "rev-parse", "HEAD");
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

function wakeText(db: Db, taskId: number, reason: WakeReason, merged: boolean | undefined): string {
  const task = getTask(db, taskId);
  if (reason === "turn") {
    return "[tandem] It's your turn: you and another subtask were each waiting for part of a file the other holds. Your request came first, so you go now; overlapping changes are sorted out when your work lands. Continue where you left off.";
  }
  if (task.parentTaskId !== null && task.worktreePath) {
    return merged
      ? "[tandem] It's your turn: the files you waited for are free, and your parent's latest code (with any work that landed) is merged into your branch. Continue where you left off."
      : "[tandem] It's your turn: the files you waited for are free. Merge your parent's latest code first (git merge <your parent's branch>), then continue.";
  }
  return reason === "landed"
    ? "[tandem] Your subtasks' work is merged into your checkout; you can write again. Check what changed (git log) before you continue."
    : "[tandem] You can write again: your subtasks stopped holding files without landing their work (closed, unlocked, or handed back unfinished). Check git log for anything that did land before you continue.";
}

const readyLabel = (reason: WakeReason, merged: boolean | undefined) =>
  `ready:${reason}:${merged === undefined ? "" : merged ? "merged" : "unmerged"}`;

function parseReady(label: string): { reason: WakeReason; merged: boolean | undefined } {
  const parts = label.slice("ready:".length).split(":");
  // rows written before reasons were recorded: "ready:", "ready:merged"
  const [reason, state] = parts.length === 1 ? ["landed", parts[0]] : parts;
  return {
    reason: reason as WakeReason,
    merged: state === "merged" ? true : state === "unmerged" ? false : undefined,
  };
}

/**
 * Wake every waiting task that can write again (or just `only`). Whoever deletes a task's
 * wait row wakes it, so two wakers never both tell it. Subtasks first get the parent's
 * latest code. Idle agents get one typed line; busy ones are told when their turn ends
 * (Stop hook, `wakeOnStop`).
 */
export function wakeWaiting(db: Db, reason: WakeReason = "released", only?: number): Wake[] {
  const waiting = (
    db.prepare("SELECT task_id FROM write_waits ORDER BY since").all() as {
      task_id: number;
    }[]
  )
    .map((r) => r.task_id)
    .filter((id) => only === undefined || id === only);
  const out: Wake[] = [];
  for (const taskId of waiting) {
    const claimed = db
      .transaction(() => {
        const row = db.prepare("SELECT label FROM write_waits WHERE task_id = ?").get(taskId) as
          | { label: string }
          | undefined;
        if (!row || !unblocked(db, taskId)) return undefined;
        db.prepare("DELETE FROM write_waits WHERE task_id = ?").run(taskId);
        return row.label;
      })
      .immediate();
    if (claimed === undefined) continue;
    const task = getTask(db, taskId);
    // already woken while busy: keep what it was going to be told
    const prior = claimed.startsWith("ready:") ? parseReady(claimed) : undefined;
    const why = prior?.reason ?? reason;
    const merged =
      prior?.merged ??
      (why !== "turn" && task.parentTaskId !== null && task.worktreePath
        ? refreshFromParent(db, task)
        : undefined);
    const text = wakeText(db, taskId, why, merged);
    const session = getActiveSession(db, taskId);
    let how: Wake["how"] = "none";
    if (session?.tmuxPane && livePaneIds().has(session.tmuxPane)) {
      how = "on-stop";
      if (session.status === "idle") {
        try {
          typeLine(session.tmuxPane, text);
          how = "typed";
        } catch {
          // told at the end of its turn instead
        }
      }
      if (how === "on-stop") {
        // unless it was told to wait again meanwhile
        db.prepare(
          "INSERT INTO write_waits (task_id, label) VALUES (?, ?) ON CONFLICT (task_id) DO NOTHING",
        ).run(taskId, readyLabel(why, merged));
      }
    }
    out.push({ taskId, reason: why, merged, how, text });
  }
  return out;
}

/** Stop hook: the wake-up line for a task whose wait ended while it was busy. */
export function wakeOnStop(db: Db, taskId: number): string | undefined {
  const row = db
    .prepare("DELETE FROM write_waits WHERE task_id = ? AND label LIKE 'ready:%' RETURNING label")
    .get(taskId) as { label: string } | undefined;
  if (!row) return undefined;
  const { reason, merged } = parseReady(row.label);
  return wakeText(db, taskId, reason, merged);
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
