import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  branchFor,
  createGoal,
  createTask,
  createWorktree,
  type Db,
  getTask,
  openDb,
  resolveDbPath,
  slugify,
  TamError,
} from "../src/core";
import { git, runTam, tamJson, tempRepo } from "./helpers";

const commit = (dir: string, msg: string) =>
  git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", msg);

let repo: ReturnType<typeof tempRepo>;
let db: Db;
let child: number;
beforeEach(() => {
  repo = tempRepo();
  db = openDb(resolveDbPath(repo.dir));
  const goalId = createGoal(db, { title: "g" }).id;
  const parent = createTask(db, { goalId, title: "Login page" });
  child = createTask(db, {
    goalId,
    title: "Write tests: OAuth callback!",
    parentTaskId: parent.id,
  }).id;
});
afterEach(() => {
  db.close();
  repo.cleanup();
});

describe("worktrees", () => {
  it("names branches and paths from the task", () => {
    expect(slugify("Write tests: OAuth callback!")).toBe("write-tests-oauth-callback");
    expect(slugify("???")).toBe("task");
    expect(branchFor({ id: 7, title: "Fix  the BUG" })).toBe("tandem/7-fix-the-bug");
  });

  it("creates the child worktree at the parent's HEAD and records it", () => {
    const head = git(repo.dir, "rev-parse", "HEAD");
    const r = createWorktree(db, child, { parentCwd: repo.dir });
    expect(r).toMatchObject({
      branch: "tandem/2-write-tests-oauth-callback",
      path: join(repo.dir, ".tam", "worktrees", "2-write-tests-oauth-callback"),
      baseRef: head,
      warnings: [],
      created: true,
    });
    expect(git(r.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(r.branch);
    expect(getTask(db, child)).toMatchObject({
      branch: r.branch,
      worktreePath: r.path,
      baseRef: head,
    });
    // the main checkout doesn't see .tam/ as untracked
    expect(git(repo.dir, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo.dir, ".git", "info", "exclude"), "utf8")).toContain("/.tam/");
  });

  it("warns that uncommitted parent changes are excluded", () => {
    writeFileSync(join(repo.dir, "wip.ts"), "x");
    const r = createWorktree(db, child, { parentCwd: repo.dir });
    expect(r.warnings[0]).toMatch(/uncommitted changes/);
  });

  it("is idempotent on retry and keeps the original base", () => {
    const first = createWorktree(db, child, { parentCwd: repo.dir });
    commit(repo.dir, "later");
    const again = createWorktree(db, child, { parentCwd: repo.dir });
    expect(again).toMatchObject({ path: first.path, branch: first.branch, created: false });
    expect(again.baseRef).toBe(first.baseRef);
    expect(git(repo.dir, "worktree", "list").split("\n")).toHaveLength(2);
  });

  it("honors baseRef and rejects unknown refs", () => {
    const base = git(repo.dir, "rev-parse", "HEAD");
    commit(repo.dir, "second");
    const r = createWorktree(db, child, { parentCwd: repo.dir, baseRef: base });
    expect(git(r.path, "rev-parse", "HEAD")).toBe(base);
    const other = createTask(db, { goalId: 1, title: "x", parentTaskId: 1 }).id;
    expect(() => createWorktree(db, other, { parentCwd: repo.dir, baseRef: "nope" })).toThrow(
      TamError,
    );
  });

  it("works when the parent itself runs in a worktree", () => {
    const parentWt = createWorktree(db, child, { parentCwd: repo.dir });
    const grandchild = createTask(db, { goalId: 1, title: "deeper", parentTaskId: child }).id;
    commit(parentWt.path, "child work");
    const r = createWorktree(db, grandchild, { parentCwd: parentWt.path });
    expect(r.path.startsWith(join(repo.dir, ".tam", "worktrees"))).toBe(true);
    expect(r.baseRef).toBe(git(parentWt.path, "rev-parse", "HEAD"));
  });
});

describe("tandem clean (worktree cleanup)", () => {
  it("removes a finished subtask's worktree, keeps its branch, and refuses unsaved work", () => {
    const r = tempRepo();
    try {
      runTam(r.dir, ["goal", "add", "g"]);
      runTam(r.dir, ["task", "add", "parent"]);
      runTam(r.dir, ["task", "add", "child", "--parent", "1"]);
      const db = openDb(resolveDbPath(r.dir));
      const wt = createWorktree(db, 2, { parentCwd: r.dir });
      db.close();

      expect(runTam(r.dir, ["clean", "2"]).stderr).toMatch(/still open/);
      runTam(r.dir, ["done", "2"]);
      writeFileSync(join(wt.path, "unsaved.txt"), "x");
      expect(runTam(r.dir, ["clean", "2"]).stderr).toMatch(/uncommitted/);
      expect(existsSync(wt.path)).toBe(true);

      rmSync(join(wt.path, "unsaved.txt"));
      const ok = runTam(r.dir, ["clean", "2"]);
      expect(ok.code).toBe(0);
      expect(ok.stdout).toContain(`branch ${wt.branch} kept`);
      expect(existsSync(wt.path)).toBe(false);
      expect(git(r.dir, "branch", "--list", wt.branch)).toContain(wt.branch);
      expect(tamJson(r.dir, ["task", "show", "2"]).data.worktreePath).toBeNull();
      expect(runTam(r.dir, ["clean", "2"]).stderr).toMatch(/no worktree/);
    } finally {
      r.cleanup();
    }
  });
});
