import { existsSync } from "node:fs";
import path from "node:path";

/**
 * The conductor is launched in a folder (WORK_DIR). That folder is the SCOPE
 * folder — the boundary for any code changes it eventually applies — while the
 * planner explores the whole repo around it. This finds the repo root by walking
 * up from `dir` for an ancestor that contains a `.git` entry.
 *
 * Returns that ancestor, or `dir` itself (resolved) when no `.git` is found — so
 * outside a git repo the scope folder and repo root simply coincide (the prior
 * behaviour, where the launch folder was the whole world).
 */
export function detectRepoRoot(dir: string): string {
  const start = path.resolve(dir);
  let cur = start;
  for (;;) {
    if (existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return start;
    cur = parent;
  }
}
