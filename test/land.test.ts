import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  createWorktree,
  type Db,
  getTask,
  landTask,
  openRepoDb,
  previewLanding,
  resolveDbPath,
  submitHandoff,
} from "../src/core";
import { inboxQueue, loadRows } from "../src/sidebar/model";
import { git, runTam, tempRepo } from "./helpers";

const commitFile = (dir: string, file: string, text: string, msg: string) => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", msg);
};

describe("landing a subtask", () => {
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  let child: number;
  let wt: string;
  beforeEach(() => {
    repo = tempRepo();
    db = openRepoDb(repo.dir);
    const g = createGoal(db, { title: "g" }).id;
    const parent = createTask(db, { goalId: g, title: "Lang" }).id;
    child = createTask(db, { goalId: g, title: "Parser", parentTaskId: parent }).id;
    wt = createWorktree(db, child, { parentCwd: repo.dir }).path;
  });
  afterEach(() => {
    db.close();
    repo.cleanup();
  });

  it("previews commits, files and readiness, then merges and closes the child", () => {
    commitFile(wt, "parse.ts", "export {}\n", "add parser");
    submitHandoff(db, { childTaskId: child, outcome: "completed", summary: "parser done" });
    const p = previewLanding(db, child, repo.dir);
    expect(p).toMatchObject({
      into: { path: repo.dir, branch: "main" },
      commits: ["add parser"],
      files: ["parse.ts"],
      conflicts: [],
      blockers: [],
      handoff: { summary: "parser done" },
    });
    expect(p.diffstat).toMatch(/1 file changed/);
    const row = loadRows(db).find((r) => r.kind === "task" && r.task.id === child);
    expect(row).toMatchObject({ readyToLand: true });
    expect(inboxQueue(loadRows(db)).map((i) => [i.row.task.id, i.reason])).toEqual([
      [child, "land"],
      [1, "news"], // the parent: its subtask was created and handed back
    ]);

    const r = landTask(db, child, { cwd: repo.dir, dbPath: resolveDbPath(repo.dir) });
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("Land #2: Parser");
    expect(git(repo.dir, "rev-parse", "HEAD")).toBe(r.commit);
    expect(getTask(db, child).lifecycle).toBe("closed");
  });

  it("refuses conflicts, dirty checkouts and empty branches, and says why", () => {
    expect(previewLanding(db, child, repo.dir).blockers).toEqual([
      "baton/2-parser has no commits that main lacks",
    ]);
    commitFile(wt, "f.txt", "child\n", "child edit");
    commitFile(repo.dir, "f.txt", "main\n", "main edit");
    writeFileSync(join(repo.dir, "f.txt"), "dirty\n");
    const p = previewLanding(db, child, repo.dir);
    expect(p.conflicts).toEqual(["f.txt"]);
    expect(p.blockers).toEqual([
      "merging would conflict in 1 file",
      `${repo.dir} has uncommitted changes in f.txt`,
    ]);
    expect(() => landTask(db, child, { cwd: repo.dir, dbPath: ":memory:" })).toThrow(
      /can't land #2/,
    );
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("main edit");
    expect(() => previewLanding(db, 1, repo.dir)).toThrow(/isn't a subtask/);
  });

  it("lands over uncommitted changes in files the merge doesn't touch", () => {
    commitFile(wt, "f.txt", "child\n", "child edit");
    commitFile(repo.dir, "other.txt", "a\n", "other");
    writeFileSync(join(repo.dir, "other.txt"), "work in progress\n");
    expect(previewLanding(db, child, repo.dir).blockers).toEqual([]);
    landTask(db, child, { cwd: repo.dir, dbPath: ":memory:" });
    expect(readFileSync(join(repo.dir, "other.txt"), "utf8")).toBe("work in progress\n");
  });
});

describe("baton land", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("previews by default and merges with --merge", () => {
    const db = openRepoDb(repo.dir);
    const g = createGoal(db, { title: "g" }).id;
    const parent = createTask(db, { goalId: g, title: "Lang" }).id;
    const child = createTask(db, { goalId: g, title: "Parser", parentTaskId: parent }).id;
    const wt = createWorktree(db, child, { parentCwd: repo.dir }).path;
    db.close();
    commitFile(wt, "parse.ts", "x\n", "add parser");

    const preview = runTam(repo.dir, ["land", "2"], { NO_COLOR: "1" });
    expect(preview.code).toBe(0);
    expect(preview.stdout).toContain("#2 Parser  baton/2-parser → main (#1's checkout)");
    expect(preview.stdout).toContain("    add parser");
    expect(preview.stdout).toContain("Ready to land: baton land 2 --merge");
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("init");

    const merged = runTam(repo.dir, ["land", "2", "--merge"], { NO_COLOR: "1" });
    expect(merged.code).toBe(0);
    expect(merged.stdout).toMatch(/^Landed #2 into main \([0-9a-f]{7}\); #2 is done\n$/);
  });
});
