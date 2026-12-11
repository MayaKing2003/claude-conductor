import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  autoLand,
  createGoal,
  createTask,
  createWorktree,
  type Db,
  getActiveSession,
  getTask,
  landTask,
  lockState,
  openRepoDb,
  previewLanding,
  recordSessionStatus,
  resolveDbPath,
  startSession,
  submitHandoff,
  takeOverStaleLock,
  withLandLock,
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
      "tandem/2-parser has no commits that main lacks",
    ]);
    commitFile(wt, "f.txt", "child\n", "child edit");
    commitFile(repo.dir, "f.txt", "main\n", "main edit");
    writeFileSync(join(repo.dir, "f.txt"), "dirty\n");
    const p = previewLanding(db, child, repo.dir);
    expect(p.conflicts).toEqual(["f.txt"]);
    expect(p.blockers).toEqual([
      "merging would conflict in 1 file",
      `${repo.dir} has uncommitted changes in f.txt (commit or stash them, then land)`,
    ]);
    expect(() => landTask(db, child, { cwd: repo.dir, dbPath: ":memory:" })).toThrow(
      /can't land #2/,
    );
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("main edit");
    expect(() => previewLanding(db, 1, repo.dir)).toThrow(/isn't a subtask/);
  });

  it("refuses when an untracked file is in the way, and says what to do", () => {
    commitFile(wt, "new.txt", "child\n", "child adds a file");
    writeFileSync(join(repo.dir, "new.txt"), "parent's scratch\n");
    writeFileSync(join(repo.dir, "unrelated.txt"), "scratch\n");
    expect(previewLanding(db, child, repo.dir).blockers).toEqual([
      `${repo.dir} has uncommitted changes in new.txt (commit or stash them, then land)`,
    ]);
  });

  it("waits for the land lock, so two landings never merge at once", () => {
    commitFile(wt, "parse.ts", "export {}\n", "add parser");
    const dbPath = resolveDbPath(repo.dir);
    const lock = join(dirname(dbPath), "land.lock");
    writeFileSync(lock, `${process.pid} another-landing`);
    expect(() => landTask(db, child, { cwd: repo.dir, dbPath, lockWaitMs: 300 })).toThrow(
      /another landing is taking too long/,
    );
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("init");
    rmSync(lock);
    landTask(db, child, { cwd: repo.dir, dbPath, lockWaitMs: 300 });
    expect(existsSync(lock)).toBe(false);
  });

  it("auto-land never stops an agent mid-turn; it says how to land later", () => {
    commitFile(wt, "parse.ts", "export {}\n", "add parser");
    submitHandoff(db, { childTaskId: child, outcome: "completed", summary: "done" });
    const s = startSession(db, { taskId: child, cwd: wt });
    recordSessionStatus(db, s.id, "waiting"); // a permission prompt
    const dbPath = resolveDbPath(repo.dir);
    const r = autoLand(db, child, { cwd: repo.dir, dbPath, turnWaitMs: 300 });
    expect(r.landed).toBe(false);
    expect(r.blockers).toEqual([`#${child}'s agent is waiting for permission`]);
    recordSessionStatus(db, s.id, "working");
    expect(autoLand(db, child, { cwd: repo.dir, dbPath, turnWaitMs: 300 }).blockers).toEqual([
      `#${child}'s agent is still working`,
    ]);
    expect(getActiveSession(db, child)?.id).toBe(s.id);
    expect(getTask(db, child).lifecycle).toBe("open");
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("init");
    recordSessionStatus(db, s.id, "idle");
    expect(autoLand(db, child, { cwd: repo.dir, dbPath, turnWaitMs: 300 }).landed).toBe(true);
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

describe("the land lock", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tandem-lock-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("takes over a lock left by a process that died", () => {
    writeFileSync(join(dir, "land.lock"), "999999999 gone");
    expect(withLandLock(join(dir, "tam.db"), 1000, () => "ran")).toBe("ran");
    expect(existsSync(join(dir, "land.lock"))).toBe(false);
  });

  it("only one waiter takes over a stale lock; a fresh lock is never removed", () => {
    const file = join(dir, "land.lock");
    writeFileSync(file, "999999999 stale");
    const seen = lockState(file);
    expect(seen).toEqual({ stale: "999999999 stale" });
    // another waiter took it over first and made its own lock
    expect(takeOverStaleLock(file, "999999999 stale")).toBe(true);
    writeFileSync(file, `${process.pid} fresh`, { flag: "wx" });
    expect(takeOverStaleLock(file, "999999999 stale")).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(`${process.pid} fresh`);
    expect(readdirSync(dir)).toEqual(["land.lock"]);
  });

  it("a lock that's gone when read means try again, not stale", () => {
    expect(lockState(join(dir, "land.lock"))).toBe("gone");
  });
});

describe("tandem land", () => {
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
    expect(preview.stdout).toContain("#2 Parser  tandem/2-parser → main (#1's checkout)");
    expect(preview.stdout).toContain("    add parser");
    expect(preview.stdout).toContain("Ready to land: tandem land 2 --merge");
    expect(git(repo.dir, "log", "-1", "--format=%s")).toBe("init");

    const merged = runTam(repo.dir, ["land", "2", "--merge"], { NO_COLOR: "1" });
    expect(merged.code).toBe(0);
    expect(merged.stdout).toMatch(/^Landed #2 into main \([0-9a-f]{7}\); #2 is done\n$/);
  });
});
