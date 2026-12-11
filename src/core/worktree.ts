// Git worktrees for child tasks.
//
// Each delegated coding task gets branch `tandem/<id>-<slug>` (older tasks: `tam/...`) checked out at
// <main repo>/.tam/worktrees/<id>-<slug>. Living under the main checkout means Claude
// Code treats it as trusted (no trust prompt for the child agent); `.tam/` is added to
// .git/info/exclude so the main checkout never shows it as untracked.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db";
import { TamError } from "./errors";
import { git, gitState } from "./git";
import { mainRepoRoot } from "./launch";
import { getActiveSession } from "./sessions";
import { getTask, setTaskWorktree } from "./tasks";
import type { Task } from "./types";

export const WORKTREE_DIR = join(".tam", "worktrees");

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "task"
  );
}

export const branchFor = (task: Pick<Task, "id" | "title">) =>
  `tandem/${task.id}-${slugify(task.title)}`;

/** Add `.tam/` to the repository's info/exclude (once). */
export function excludeTamDir(root: string): void {
  const commonDir = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const file = join(commonDir, "info", "exclude");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split("\n").some((l) => l.trim() === "/.tam/" || l.trim() === ".tam/")) return;
  mkdirSync(join(commonDir, "info"), { recursive: true });
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}/.tam/\n`);
}

function registeredWorktrees(root: string): Map<string, string | null> {
  // path -> branch (refs/heads/... stripped), from porcelain output
  const map = new Map<string, string | null>();
  let path: string | undefined;
  for (const line of git(root, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) {
      path = line.slice("worktree ".length);
      map.set(path, null);
    } else if (line.startsWith("branch ") && path) {
      map.set(path, line.slice("branch refs/heads/".length));
    }
  }
  return map;
}

const branchExists = (root: string, branch: string) => {
  try {
    git(root, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

export interface WorktreeResult {
  path: string;
  branch: string;
  baseRef: string;
  /** e.g. uncommitted parent changes that the child won't see. */
  warnings: string[];
  /** False if an existing worktree was reused (e.g. on retry). */
  created: boolean;
}

/**
 * Create (or reuse) the worktree for `taskId`, based on `baseRef` or else the committed
 * HEAD of `parentCwd`, and record it on the task.
 */
export function createWorktree(
  db: Db,
  taskId: number,
  opts: { parentCwd: string; baseRef?: string },
): WorktreeResult {
  const task = getTask(db, taskId);
  const root = mainRepoRoot(opts.parentCwd);
  const branch = task.branch ?? branchFor(task);
  const path = task.worktreePath ?? join(root, WORKTREE_DIR, `${task.id}-${slugify(task.title)}`);
  const warnings: string[] = [];

  const parent = gitState(opts.parentCwd);
  let baseRef: string;
  try {
    baseRef = git(opts.parentCwd, "rev-parse", "--verify", `${opts.baseRef ?? "HEAD"}^{commit}`);
  } catch {
    throw new TamError(
      "INVALID_INPUT",
      opts.baseRef ? `unknown git ref: ${opts.baseRef}` : "the parent has no commits yet",
      opts.baseRef ? "pass a branch, tag or commit" : "commit something before delegating",
    );
  }
  if (!opts.baseRef && parent.dirty) {
    warnings.push(
      "the parent worktree has uncommitted changes; the child starts from the last commit and won't see them",
    );
  }

  const existing = registeredWorktrees(root);
  let created = false;
  if (existing.has(path)) {
    if (existing.get(path) !== branch) {
      throw new TamError(
        "CONFLICT",
        `${path} is a worktree for ${existing.get(path) ?? "a detached HEAD"}, not ${branch}`,
      );
    }
  } else {
    if (existsSync(path)) {
      throw new TamError(
        "CONFLICT",
        `${path} exists but is not a git worktree`,
        "move it aside and retry",
      );
    }
    excludeTamDir(root);
    mkdirSync(join(root, WORKTREE_DIR), { recursive: true });
    if (branchExists(root, branch)) git(root, "worktree", "add", "--quiet", path, branch);
    else git(root, "worktree", "add", "--quiet", "-b", branch, path, baseRef);
    created = true;
  }
  if (!created && task.baseRef) baseRef = task.baseRef; // a retry keeps the original base
  setTaskWorktree(db, task.id, { branch, worktreePath: path, baseRef });
  return { path, branch, baseRef, warnings, created };
}

/**
 * Remove a finished subtask's worktree. Its branch (and so its commits) is kept, so it can
 * still be landed or inspected. Refuses while the task is open or its agent is running,
 * and when the worktree has uncommitted changes, which would be lost.
 */
export function removeWorktree(
  db: Db,
  taskId: number,
  root: string,
): { path: string; branch: string | null } {
  const task = getTask(db, taskId);
  if (!task.worktreePath) {
    throw new TamError("INVALID_INPUT", `task #${taskId} has no worktree`);
  }
  if (task.lifecycle === "open") {
    throw new TamError(
      "NOT_OPEN",
      `task #${taskId} is still open`,
      "land it or close it first (`tandem land`, `tandem done`)",
    );
  }
  if (getActiveSession(db, taskId)) {
    throw new TamError(
      "CONFLICT",
      `task #${taskId}'s agent is still running`,
      `tandem stop ${taskId}`,
    );
  }
  const path = task.worktreePath;
  if (existsSync(path)) {
    if (gitState(path).dirty) {
      throw new TamError(
        "CONFLICT",
        `${path} has uncommitted changes`,
        "commit or discard them first; Tandem won't delete unsaved work",
      );
    }
    git(root, "worktree", "remove", path);
  } else {
    git(root, "worktree", "prune"); // deleted by hand: forget it
  }
  db.prepare("UPDATE tasks SET worktree_path = NULL WHERE id = ?").run(taskId);
  return { path, branch: task.branch };
}
