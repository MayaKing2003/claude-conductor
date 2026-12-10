// Landing lane: bring a finished subtask's branch home. `previewLanding` shows what
// merging the child's branch into its parent's checkout would do (commits, files,
// conflicts, the child's result); `landTask` merges it and closes the child.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChainStart } from "./chains";
import { startReadyTasks } from "./chains";
import { getLatestCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { TamError } from "./errors";
import { git } from "./git";
import { listHandoffsFrom } from "./handoffs";
import { mainRepoRoot } from "./launch";
import { unleasedConflicts, type Wake, wakeWaiting } from "./leases";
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

export function previewLanding(
  db: Db,
  childId: number,
  cwd: string,
  /** Auto-land: the child handed back and finished its turn; its agent is stopped after. */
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
  if (commits.length === 0)
    blockers.push(`${branch} has no commits that ${into.branch ?? "HEAD"} lacks`);
  if (conflicts.length)
    blockers.push(
      `merging would conflict in ${conflicts.length} file${conflicts.length === 1 ? "" : "s"}`,
    );
  if (!opts.allowLiveAgent && getActiveSession(db, child.id)) {
    blockers.push(`#${child.id}'s agent is still running`);
  }
  if (!into.branch) blockers.push(`${path} isn't on a branch (detached HEAD)`);
  // git merges over uncommitted changes as long as they're in other files
  const dirty = tryGit(path, "status", "--porcelain", "--untracked-files=no")
    .out.split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^.* -> /, ""));
  const touched = dirty.filter((f) => files.includes(f));
  if (touched.length) {
    blockers.push(`${path} has uncommitted changes in ${touched.join(", ")}`);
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

/** Merge the child's branch into the parent's checkout (no fast-forward) and close it. */
export function landTask(
  db: Db,
  childId: number,
  opts: { cwd: string; dbPath: string; allowLiveAgent?: boolean },
): LandResult {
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
  setTaskLifecycle(db, childId, "closed"); // also releases its leases
  let woke: Wake[] = [];
  try {
    woke = wakeWaiting(db, mainRepoRoot(opts.cwd));
  } catch {
    // best effort: waiting agents are also told on their next Stop
  }
  let started: ChainStart[] = [];
  try {
    started = startReadyTasks(db, { root: mainRepoRoot(opts.cwd), dbPath: opts.dbPath });
  } catch {
    // best effort
  }
  return { preview, commit, started, warnings, woke };
}

/** One landing at a time: an exclusive lock file next to the DB. */
function withLandLock<T>(dbPath: string, waitMs: number, fn: () => T): T {
  const file = join(dirname(dbPath), "land.lock");
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      break;
    } catch {
      if (lockIsStale(file)) {
        rmSync(file, { force: true });
        continue;
      }
      if (Date.now() > end) throw new TamError("CONFLICT", "another landing is taking too long");
      sleepSync(250);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(file, { force: true });
  }
}

function lockIsStale(file: string): boolean {
  try {
    const pid = Number(readFileSync(file, "utf8"));
    if (!pid) return Date.now() - statSync(file).mtimeMs > 60_000;
    process.kill(pid, 0); // throws if that process is gone
    return Date.now() - statSync(file).mtimeMs > 10 * 60_000;
  } catch (err) {
    return (err as { code?: string }).code !== "EPERM";
  }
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
      `[baton] Your work can't land yet: it conflicts with work that landed first in ${preview.conflicts.join(", ")}. Merge ${into} into your branch (git merge ${into}), resolve each conflict keeping both sides' intent, run the project's checks, commit, and call submit_handoff again.`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Land a subtask that handed back a completed result, with no one at the keyboard: waits
 * for its agent to end its turn, then lands in request order (the land lock). Not clean
 * (conflicts, overlapping uncommitted changes): leaves it for `baton land` and pings.
 */
export function autoLand(
  db: Db,
  childId: number,
  opts: { cwd: string; dbPath: string; turnWaitMs?: number; lockWaitMs?: number },
): AutoLandResult {
  const turnEnd = Date.now() + (opts.turnWaitMs ?? 120_000);
  while (Date.now() < turnEnd) {
    const s = getActiveSession(db, childId);
    if (!s || (s.status !== "working" && s.status !== "starting")) break;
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
          message: `Subtask #${childId} can't land by itself: ${preview.blockers.join("; ")}. Run baton land ${childId}.`,
        });
      } catch {
        // best effort
      }
      return { landed: false, blockers: preview.blockers };
    }
    const result = landTask(db, childId, { ...opts, allowLiveAgent: true });
    return { landed: true, result, blockers: [] };
  });
}
