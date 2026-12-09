// Landing lane: bring a finished subtask's branch home. `previewLanding` shows what
// merging the child's branch into its parent's checkout would do (commits, files,
// conflicts, the child's result); `landTask` merges it and closes the child.
import { execFileSync } from "node:child_process";
import type { ChainStart } from "./chains";
import { startReadyTasks } from "./chains";
import { getLatestCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { TamError } from "./errors";
import { git } from "./git";
import { listHandoffsFrom } from "./handoffs";
import { mainRepoRoot } from "./launch";
import { getActiveSession } from "./sessions";
import { getTask, setTaskLifecycle } from "./tasks";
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

export function previewLanding(db: Db, childId: number, cwd: string): LandingPreview {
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
  if (getActiveSession(db, child.id)) blockers.push(`#${child.id}'s agent is still running`);
  if (!into.branch) blockers.push(`${path} isn't on a branch (detached HEAD)`);
  if (tryGit(path, "status", "--porcelain", "--untracked-files=no").out) {
    blockers.push(`${path} has uncommitted changes`);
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
}

/** Merge the child's branch into the parent's checkout (no fast-forward) and close it. */
export function landTask(
  db: Db,
  childId: number,
  opts: { cwd: string; dbPath: string },
): LandResult {
  const preview = previewLanding(db, childId, opts.cwd);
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
  setTaskLifecycle(db, childId, "closed");
  let started: ChainStart[] = [];
  try {
    started = startReadyTasks(db, { root: mainRepoRoot(opts.cwd), dbPath: opts.dbPath });
  } catch {
    // best effort
  }
  return { preview, commit, started };
}
