// Landing lane: bring a finished subtask's branch home. `previewLanding` shows what
// merging the child's branch into its parent's checkout would do (commits, files,
// conflicts, the child's result); `landTask` merges it and closes the child. `autoLand`
// does that by itself when a subtask hands back a completed result and its agent goes
// idle, sends conflicts back to the subtask, and pings the person when it can't land.
// Landings take turns through a lock file next to the DB.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChainStart } from "./chains";
import { startReadyTasks } from "./chains";
import { getLatestCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { TamError } from "./errors";
import { git } from "./git";
import { listHandoffsFrom } from "./handoffs";
import { mainRepoRoot } from "./launch";
import { releaseLeases, unleasedConflicts, type Wake } from "./leases";
import { sendPing } from "./notify";
import { endSession, getActiveSession } from "./sessions";
import { sleepSync, typeLine } from "./steps";
import { getTask, setTaskLifecycle } from "./tasks";
import { killPane, livePaneIds } from "./tmux";
import type { Handoff, Task } from "./types";
import { latestVerification, type Verdict } from "./verify";

export interface LandingPreview {
  child: Pick<Task, "id" | "title" | "branch">;
  parent: Pick<Task, "id" | "title">;
  /** The checkout the branch merges into (the parent's worktree, or the main one). */
  into: { path: string; branch: string | null };
  /** Child commits the parent doesn't have, newest first. */
  commits: string[];
  /** `git diff --stat` summary line, e.g. "3 files changed, 40 insertions(+)". */
  diffstat: string;
  files: string[];
  /** Files that would conflict. */
  conflicts: string[];
  handoff: Handoff | null;
  verdict: Verdict | null;
  /** Reasons it can't land right now (empty: ready). */
  blockers: string[];
}

function tryGit(cwd: string, ...args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: git(cwd, ...args) };
  } catch (err) {
    const e = err as { stdout?: Buffer | string };
    return { ok: false, out: String(e.stdout ?? "").trim() };
  }
}

/** Files with uncommitted changes in a checkout, untracked ones included. */
function dirtyFiles(cwd: string): string[] {
  let out: string;
  try {
    out = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return [];
  }
  const entries = out.split("\0");
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as string;
    if (!e) continue;
    files.push(e.slice(3));
    if (e[0] === "R" || e[0] === "C") i++; // a rename's old name follows
  }
  return files;
}

export function previewLanding(
  db: Db,
  childId: number,
  cwd: string,
  /** Auto-land: the child handed back and its agent is idle; it is stopped after. */
  opts: { allowLiveAgent?: boolean } = {},
): LandingPreview {
  const child = getTask(db, childId);
  if (child.parentTaskId === null) {
    throw new TamError(
      "NO_PARENT",
      `task #${childId} isn't a subtask; there's nothing to land it into`,
    );
  }
  if (!child.branch) {
    throw new TamError(
      "INVALID_INPUT",
      `task #${childId} has no branch of its own`,
      "only delegated subtasks (with worktrees) can land",
    );
  }
  const parent = getTask(db, child.parentTaskId);
  const path = parent.worktreePath ?? mainRepoRoot(cwd);
  const head = tryGit(path, "symbolic-ref", "--quiet", "--short", "HEAD");
  const into = { path, branch: head.ok ? head.out : null };
  const branch = child.branch;

  const blockers: string[] = [];
  if (!tryGit(path, "rev-parse", "--verify", `${branch}^{commit}`).ok) {
    throw new TamError("NOT_FOUND", `branch ${branch} doesn't exist any more`);
  }
  const commits = tryGit(path, "log", "--format=%s", `HEAD..${branch}`)
    .out.split("\n")
    .filter(Boolean);
  const stat = tryGit(path, "diff", "--stat", `HEAD...${branch}`).out.split("\n");
  const files = tryGit(path, "diff", "--name-only", `HEAD...${branch}`)
    .out.split("\n")
    .filter(Boolean);
  const merge = tryGit(
    path,
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "HEAD",
    branch,
  );
  const conflicts = merge.ok ? [] : merge.out.split("\n").slice(1).filter(Boolean);

  if (child.lifecycle !== "open") blockers.push(`#${child.id} is already ${child.lifecycle}`);
  const openKids = db
    .prepare("SELECT id FROM tasks WHERE parent_task_id = ? AND lifecycle = 'open'")
    .all(child.id) as { id: number }[];
  if (openKids.length) {
    blockers.push(
      `its own subtask${openKids.length > 1 ? "s" : ""} ${openKids.map((k) => `#${k.id}`).join(", ")} ${openKids.length > 1 ? "are" : "is"} still open: land or close ${openKids.length > 1 ? "them" : "it"} first`,
    );
  }
  if (commits.length === 0)
    blockers.push(`${branch} has no commits that ${into.branch ?? "HEAD"} lacks`);
  if (conflicts.length)
    blockers.push(
      `merging would conflict in ${conflicts.length} file${conflicts.length === 1 ? "" : "s"}`,
    );
  const live = getActiveSession(db, child.id);
  if (live && !opts.allowLiveAgent) blockers.push(`#${child.id}'s agent is still running`);
  else if (live && live.status !== "idle") {
    // never stop an agent mid-turn or at a permission prompt
    blockers.push(
      `#${child.id}'s agent is ${live.status === "waiting" ? "waiting for permission" : "still working"}`,
    );
  }
  if (!into.branch) blockers.push(`${path} isn't on a branch (detached HEAD)`);
  // git merges over uncommitted (and untracked) changes as long as they're in other files
  const touched = dirtyFiles(path).filter((f) => files.includes(f));
  if (touched.length) {
    blockers.push(
      `${path} has uncommitted changes in ${touched.join(", ")} (commit or stash them, then land)`,
    );
  }

  const cp = getLatestCheckpoint(db, child.id);
  return {
    child: { id: child.id, title: child.title, branch },
    parent: { id: parent.id, title: parent.title },
    into,
    commits,
    diffstat: stat.at(-1)?.trim() ?? "",
    files,
    conflicts,
    handoff: listHandoffsFrom(db, child.id).at(-1) ?? null,
    verdict: cp ? (latestVerification(db, cp.id)?.verdict ?? null) : null,
    blockers,
  };
}

export interface LandResult {
  preview: LandingPreview;
  /** The merge commit. */
  commit: string;
  /** Tasks that were waiting for this one and started. */
  started: ChainStart[];
  /** Files the child changed without a lease that another task holds (shell writes). */
  warnings: string[];
  /** Tasks that were waiting to write and were told they can go on. */
  woke: Wake[];
}

export interface LandOptions {
  cwd: string;
  dbPath: string;
  allowLiveAgent?: boolean;
  /** How long to wait for another landing to finish. */
  lockWaitMs?: number;
  /** The caller already holds the land lock. */
  haveLock?: boolean;
}

/**
 * Merge the child's branch into the parent's checkout (no fast-forward) and close it.
 * One landing at a time: it waits for the land lock.
 */
export function landTask(db: Db, childId: number, opts: LandOptions): LandResult {
  if (!opts.haveLock) {
    return withLandLock(opts.dbPath, opts.lockWaitMs ?? 60_000, () =>
      landTask(db, childId, { ...opts, haveLock: true }),
    );
  }
  const preview = previewLanding(db, childId, opts.cwd, opts);
  if (preview.blockers.length) {
    throw new TamError("CONFLICT", `can't land #${childId}: ${preview.blockers.join("; ")}`);
  }
  const { path } = preview.into;
  try {
    execFileSync(
      "git",
      [
        "merge",
        "--no-ff",
        "-m",
        `Land #${childId}: ${preview.child.title}`,
        preview.child.branch ?? "",
      ],
      { cwd: path, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (err) {
    tryGit(path, "merge", "--abort");
    const e = err as { stderr?: Buffer };
    throw new TamError(
      "CONFLICT",
      `git merge failed: ${String(e.stderr ?? "").trim() || "unknown error"}`,
    );
  }
  const commit = git(path, "rev-parse", "HEAD");
  const conflicts = unleasedConflicts(db, childId, preview.files);
  const warnings = conflicts.length
    ? [
        `#${childId} changed ${conflicts.join(", ")} without a lease while another subtask holds one (a shell write?); check the merge`,
      ]
    : [];
  const live = getActiveSession(db, childId);
  if (live) {
    if (live.tmuxPane) killPane(live.tmuxPane);
    endSession(db, live.id, "landed");
  }
  const { woke } = releaseLeases(db, childId, "landed");
  setTaskLifecycle(db, childId, "closed");
  let started: ChainStart[] = [];
  try {
    started = startReadyTasks(db, { root: mainRepoRoot(opts.cwd), dbPath: opts.dbPath });
  } catch {
    // best effort
  }
  return { preview, commit, started, warnings, woke };
}

/**
 * One landing at a time: an exclusive lock file next to the DB, holding "<pid> <nonce>".
 * Waiters poll, so the next landing is whoever tries first, not whoever asked first.
 */
export function withLandLock<T>(dbPath: string, waitMs: number, fn: () => T): T {
  if (dbPath === ":memory:") return fn(); // no other process can share this DB
  const file = join(dirname(dbPath), "land.lock");
  const mine = `${process.pid} ${randomUUID()}`;
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(file, mine, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as { code?: string }).code !== "EEXIST") throw err;
    }
    const state = lockState(file);
    if (state === "gone") continue; // released between our two looks
    if (state !== "live" && takeOverStaleLock(file, state.stale)) continue;
    if (Date.now() > end) {
      throw new TamError(
        "CONFLICT",
        "another landing is taking too long",
        `try again shortly; if no landing is running, delete ${file}`,
      );
    }
    sleepSync(250);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(file, "utf8") === mine) rmSync(file, { force: true });
    } catch {
      // already gone
    }
  }
}

/** The land lock: free ("gone"), held by a running landing, or left behind (its content). */
export function lockState(file: string): "gone" | "live" | { stale: string } {
  let text: string;
  let age: number;
  try {
    text = readFileSync(file, "utf8");
    age = Date.now() - statSync(file).mtimeMs;
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return "gone";
    throw err;
  }
  const pid = Number(text.split(" ")[0]);
  // just created and not written yet, or not ours: give it a minute
  if (!Number.isInteger(pid) || pid <= 0) return age > 60_000 ? { stale: text } : "live";
  try {
    process.kill(pid, 0); // throws if that process is gone
  } catch (err) {
    return (err as { code?: string }).code === "EPERM" ? "live" : { stale: text };
  }
  return age > 10 * 60_000 ? { stale: text } : "live";
}

/**
 * Remove a stale lock whose content was `seen`, atomically: move it aside under a unique
 * name (only one waiter's rename succeeds), and if what moved isn't what we judged stale
 * (a newer lock replaced it), put it back. True when the stale lock is gone.
 */
export function takeOverStaleLock(file: string, seen: string): boolean {
  const aside = `${file}.${process.pid}.${randomUUID()}`;
  try {
    renameSync(file, aside);
  } catch {
    return false; // another waiter moved it first
  }
  let moved = "";
  try {
    moved = readFileSync(aside, "utf8");
  } catch {
    // unreadable: treat as changed
  }
  if (moved === seen) {
    rmSync(aside, { force: true });
    return true;
  }
  try {
    linkSync(aside, file); // fails if yet another lock was created meanwhile
  } catch {
    // that one holds the lock now
  }
  rmSync(aside, { force: true });
  return false;
}

export interface AutoLandResult {
  landed: boolean;
  result?: LandResult;
  /** Conflicts were sent back to the subtask's agent to resolve. */
  sentBack?: boolean;
  blockers: string[];
}

/** Ask the subtask's idle agent to merge its parent's code and hand back again. */
function sendBack(db: Db, preview: LandingPreview): boolean {
  const session = getActiveSession(db, preview.child.id);
  if (!session?.tmuxPane || session.status !== "idle" || !livePaneIds().has(session.tmuxPane))
    return false;
  const into = preview.into.branch ?? "your parent's branch";
  try {
    typeLine(
      session.tmuxPane,
      `[tandem] Your work can't land yet: it conflicts with work that landed first in ${preview.conflicts.join(", ")}. Merge ${into} into your branch (git merge ${into}), resolve each conflict keeping both sides' intent, run the project's checks, commit, and call submit_handoff again.`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Land a subtask that handed back a completed result, with no one at the keyboard: waits
 * for its agent to go idle, then lands, one landing at a time (the land lock). An agent
 * still working or at a permission prompt is never stopped, and conflicts or overlapping
 * uncommitted changes aren't forced: it pings the person with how to land it later.
 */
export function autoLand(
  db: Db,
  childId: number,
  opts: { cwd: string; dbPath: string; turnWaitMs?: number; lockWaitMs?: number },
): AutoLandResult {
  const turnEnd = Date.now() + (opts.turnWaitMs ?? 120_000);
  while (Date.now() < turnEnd) {
    const s = getActiveSession(db, childId);
    if (!s || s.status === "idle") break;
    sleepSync(250);
  }
  return withLandLock(opts.dbPath, opts.lockWaitMs ?? 10 * 60_000, () => {
    const child = getTask(db, childId);
    if (child.lifecycle !== "open")
      return { landed: false, blockers: [`#${childId} is ${child.lifecycle}`] };
    const preview = previewLanding(db, childId, opts.cwd, { allowLiveAgent: true });
    if (preview.blockers.length) {
      // only conflicts in the way: the subtask merges and resolves, then hands back again
      if (preview.conflicts.length && preview.blockers.length === 1 && sendBack(db, preview)) {
        return { landed: false, sentBack: true, blockers: preview.blockers };
      }
      try {
        sendPing(db, {
          kind: "needs-you",
          taskId: preview.parent.id,
          title: child.title,
          message: `Subtask #${childId} couldn't land yet: ${preview.blockers.join("; ")}. When that's sorted, check it with tandem land ${childId} and land it with tandem land ${childId} --merge.`,
        });
      } catch {
        // best effort
      }
      return { landed: false, blockers: preview.blockers };
    }
    const result = landTask(db, childId, { ...opts, allowLiveAgent: true, haveLock: true });
    return { landed: true, result, blockers: [] };
  });
}
