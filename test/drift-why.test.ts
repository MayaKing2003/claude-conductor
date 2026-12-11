import { writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkpointDrift,
  createGoal,
  createTask,
  type Db,
  deleteTask,
  driftNudge,
  ftsQuery,
  getLatestCheckpoint,
  gitState,
  NUDGE_AGE_MS,
  NUDGE_EVERY_MS,
  openDb,
  openRepoDb,
  type Session,
  saveCheckpoint,
  searchRecord,
  snapshotOnEnd,
  startSession,
  submitHandoff,
  takeDriftNudge,
} from "../src/core";
import { migrate } from "../src/core/db";
import { MIGRATIONS } from "../src/core/schema";
import { handleHook } from "../src/hooks";
import { git, runTam, tempRepo } from "./helpers";

const commit = (dir: string, msg: string) =>
  git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", msg);

describe("checkpoint drift", () => {
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  let taskId: number;
  let s: Session;
  beforeEach(() => {
    repo = tempRepo();
    db = openDb(":memory:");
    const g = createGoal(db, { title: "g" }).id;
    taskId = createTask(db, { goalId: g, title: "t" }).id;
    s = startSession(db, { taskId, cwd: repo.dir });
    saveCheckpoint(db, { taskId, nextSteps: ["write tests"], git: gitState(repo.dir) });
  });
  afterEach(() => {
    db.close();
    repo.cleanup();
  });

  it("counts commits since the latest checkpoint", () => {
    commit(repo.dir, "one");
    commit(repo.dir, "two");
    const d = checkpointDrift(db, taskId, repo.dir);
    expect(d.commits).toEqual(["two", "one"]);
    expect(d.dirty).toBe(false);
  });

  it("nudges at three commits, or when an old checkpoint has unsaved work", () => {
    const latest = getLatestCheckpoint(db, taskId) ?? null;
    const at = (ms: number) => new Date(Date.parse(latest?.createdAt ?? "") + ms).toISOString();
    const base = { dirty: false, head: "x", latest };
    expect(driftNudge({ ...base, commits: ["a", "b"] }, at(60_000))).toBeUndefined();
    expect(driftNudge({ ...base, commits: ["a", "b", "c"] }, at(60_000))).toMatch(
      /^\[tandem\] This task has 3 commits since the last checkpoint \(.+ ago\)\. .*save_checkpoint/,
    );
    expect(driftNudge({ ...base, commits: [] }, at(NUDGE_AGE_MS + 1))).toBeUndefined();
    expect(driftNudge({ ...base, commits: [], dirty: true }, at(NUDGE_AGE_MS + 1))).toContain(
      "uncommitted changes",
    );
  });

  it("throttles nudges per session and delivers them on UserPromptSubmit", () => {
    for (const m of ["a", "b", "c"]) commit(repo.dir, m);
    const now = new Date().toISOString();
    expect(takeDriftNudge(db, s, now)).toContain("3 commits");
    expect(takeDriftNudge(db, s, now)).toBeUndefined();
    const later = new Date(Date.now() + NUDGE_EVERY_MS + 1000).toISOString();
    expect(takeDriftNudge(db, s, later)).toContain("3 commits");

    db.prepare("UPDATE sessions SET last_nudge_at = NULL").run();
    const out = handleHook(db, s.id, "UserPromptSubmit", { prompt: "go" });
    expect(JSON.stringify(out)).toContain("save_checkpoint");
  });

  it("snapshots unsaved commits when the session ends, once", () => {
    commit(repo.dir, "add parser");
    commit(repo.dir, "fix parser");
    const cp = snapshotOnEnd(db, s.id);
    expect(cp).toMatchObject({
      kind: "auto",
      completed: ["commit: add parser", "commit: fix parser"],
      nextSteps: ["write tests"],
    });
    expect(snapshotOnEnd(db, s.id)).toBeUndefined(); // nothing new since
  });

  it("an automatic snapshot carries the last summary forward", () => {
    saveCheckpoint(db, {
      taskId: s.taskId,
      sessionId: s.id,
      requests: ['"keep the API stable"'],
      current: "rewriting parse()",
      tried: ["regex parser: too slow"],
      files: ["src/parse.ts"],
      verification: [{ command: "npm test", result: "passed" }],
      nextSteps: ["error cases"],
      git: gitState(repo.dir),
    });
    commit(repo.dir, "parser");
    expect(snapshotOnEnd(db, s.id)).toMatchObject({
      kind: "auto",
      requests: ['"keep the API stable"'],
      current: "rewriting parse()",
      tried: ["regex parser: too slow"],
      files: ["src/parse.ts"],
      nextSteps: ["error cases"],
      completed: ["commit: parser"],
    });
  });

  it("snapshots uncommitted changes, but not the same ones twice", () => {
    writeFileSync(join(repo.dir, "wip.txt"), "x");
    expect(snapshotOnEnd(db, s.id)?.git.dirty).toBe(true);
    expect(snapshotOnEnd(db, s.id)).toBeUndefined();
  });

  it("saves nothing when the record is current", () => {
    expect(snapshotOnEnd(db, s.id)).toBeUndefined();
    handleHook(db, s.id, "SessionEnd", { reason: "logout" });
    expect(getLatestCheckpoint(db, taskId)?.kind).not.toBe("auto");
  });
});

describe("searchRecord", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it("finds decisions first, across tasks and handoffs, and forgets deleted tasks", () => {
    const g = createGoal(db, { title: "g" }).id;
    const auth = createTask(db, { goalId: g, title: "Login" });
    const child = createTask(db, { goalId: g, title: "Tokens", parentTaskId: auth.id });
    const other = createTask(db, { goalId: g, title: "Other" });
    saveCheckpoint(db, {
      taskId: auth.id,
      completed: ["rewrote src/auth.ts"],
      decisions: ["src/auth.ts keeps sessions in cookies, not localStorage"],
      nextSteps: ["unrelated"],
    });
    saveCheckpoint(db, { taskId: other.id, notes: "src/auth.ts is fragile" });
    submitHandoff(db, {
      childTaskId: child.id,
      outcome: "completed",
      summary: "JWT rotation in src/auth.ts",
    });

    const hits = searchRecord(db, ["src/auth.ts"]);
    expect(hits.map((h) => [h.taskId, h.section])).toEqual([
      [auth.id, "decision"],
      [other.id, "note"],
      [child.id, "handoff"],
      [auth.id, "completed"],
    ]);
    expect(hits[0]).toMatchObject({ taskTitle: "Login", text: expect.stringContaining("cookies") });
    expect(searchRecord(db, ["cookies", "localStorage"])).toHaveLength(1);
    expect(searchRecord(db, ["nowhere"])).toEqual([]);

    deleteTask(db, other.id);
    expect(searchRecord(db, ["fragile"])).toEqual([]);
  });

  it("indexes records saved before the search index existed", () => {
    const old = new Database(":memory:") as unknown as Db;
    old.pragma("foreign_keys = ON");
    migrate(old, MIGRATIONS.slice(0, 3));
    const g = createGoal(old, { title: "g" }).id;
    const t = createTask(old, { goalId: g, title: "Old" });
    // the columns of that schema version, not today's saveCheckpoint
    old
      .prepare("INSERT INTO checkpoints (task_id, blockers) VALUES (?, ?)")
      .run(t.id, JSON.stringify(["waiting on the vendor API key"]));
    migrate(old);
    expect(searchRecord(old, ["vendor"])).toMatchObject([{ taskId: t.id, section: "blocker" }]);
    old.close();
  });

  it("treats input as literal phrases and rejects an empty search", () => {
    expect(ftsQuery(['a"b', "OR"])).toBe('"a""b" AND "OR"');
    expect(() => ftsQuery([" "])).toThrow(/nothing to search for/);
  });
});

describe("tandem why", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("prints matching record lines", () => {
    const db = openRepoDb(repo.dir);
    const g = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId: g, title: "Add login" });
    saveCheckpoint(db, { taskId: t.id, decisions: ["bcrypt cost 12 for src/auth.ts"] });
    db.close();
    const r = runTam(repo.dir, ["why", "src/auth.ts"], { NO_COLOR: "1" });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(
      /^#1 Add login · decision · .+\n {2}bcrypt cost 12 for src\/auth\.ts\n$/,
    );

    expect(runTam(repo.dir, ["why", "zzz"]).stdout).toBe("nothing in the record matches\n");
  });
});
