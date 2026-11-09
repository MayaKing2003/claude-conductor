// Git helpers. Read-only state collection is best effort: failures become nulls.
import { execFileSync } from "node:child_process";
import type { GitState } from "./types";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

function tryGit(cwd: string, ...args: string[]): string | null {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

/** Current branch (null if detached), HEAD commit (null if none yet), uncommitted changes. */
export function gitState(cwd: string): GitState {
  const branch = tryGit(cwd, "symbolic-ref", "--quiet", "--short", "HEAD");
  const commit = tryGit(cwd, "rev-parse", "--verify", "--quiet", "HEAD");
  const status = tryGit(cwd, "status", "--porcelain");
  return {
    branch: branch || null,
    commit: commit || null,
    dirty: status === null ? null : status.length > 0,
  };
}
