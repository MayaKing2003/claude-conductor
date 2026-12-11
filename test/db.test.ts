import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, migrate, openDb, resolveDbPath } from "../src/core/db";
import { MIGRATIONS } from "../src/core/schema";
import { git, tempRepo } from "./helpers";

describe("resolveDbPath", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("puts the DB in the git common dir", () => {
    expect(resolveDbPath(repo.dir)).toBe(join(repo.dir, ".git", "tam", "tam.db"));
  });

  it("resolves to the same DB from a linked worktree and a subdirectory", () => {
    const wt = join(repo.root, "wt");
    git(repo.dir, "worktree", "add", "-q", "-b", "child", wt);
    expect(resolveDbPath(wt)).toBe(resolveDbPath(repo.dir));
    const sub = join(wt, "a", "b");
    mkdirSync(sub, { recursive: true });
    expect(resolveDbPath(sub)).toBe(resolveDbPath(repo.dir));
  });

  it("errors outside a git repo", () => {
    expect(() => resolveDbPath(repo.root)).toThrow(/not inside a git repository/);
  });
});

describe("openDb", () => {
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  beforeEach(() => {
    repo = tempRepo();
    db = openDb(resolveDbPath(repo.dir));
  });
  afterEach(() => {
    db.close();
    repo.cleanup();
  });

  it("enables WAL, foreign keys, and a busy timeout", () => {
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
  });

  it("migrates to the latest version and re-opening is a no-op", () => {
    expect(db.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    const again = openDb(resolveDbPath(repo.dir));
    expect(again.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    again.close();
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
  });

  it("refuses a DB from a newer schema", () => {
    db.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    expect(() => migrate(db)).toThrow(/newer than this Tandem/);
  });
});

describe("schema constraints", () => {
  let db: Db;
  let goal: number;
  const addTask = (title: string, parent: number | null = null) =>
    Number(
      db
        .prepare("INSERT INTO tasks (goal_id, parent_task_id, title) VALUES (?, ?, ?)")
        .run(goal, parent, title).lastInsertRowid,
    );
  const addSession = (id: string, task: number, status = "starting") =>
    db
      .prepare(
        "INSERT INTO sessions (id, task_id, claude_session_id, cwd, status) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, task, `claude-${id}`, "/tmp", status);

  beforeEach(() => {
    db = openDb(":memory:");
    goal = Number(db.prepare("INSERT INTO goals (title) VALUES ('g')").run().lastInsertRowid);
  });
  afterEach(() => db.close());

  it("allows only one non-stopped session per task", () => {
    const t = addTask("t");
    addSession("s1", t);
    expect(() => addSession("s2", t)).toThrow(/UNIQUE/);
    db.prepare("UPDATE sessions SET status = 'stopped' WHERE id = 's1'").run();
    expect(() => addSession("s2", t)).not.toThrow();
    // a stopped session never blocks: several may exist
    db.prepare("UPDATE sessions SET status = 'stopped' WHERE id = 's2'").run();
    expect(() => addSession("s3", t, "stopped")).not.toThrow();
  });

  it("treats unknown status as live", () => {
    const t = addTask("t");
    addSession("s1", t, "unknown");
    expect(() => addSession("s2", t)).toThrow(/UNIQUE/);
  });

  it("refuses to delete a task that has children, or a goal that has tasks", () => {
    const parent = addTask("parent");
    const child = addTask("child", parent);
    expect(() => db.prepare("DELETE FROM tasks WHERE id = ?").run(parent)).toThrow(/FOREIGN KEY/);
    expect(() => db.prepare("DELETE FROM goals WHERE id = ?").run(goal)).toThrow(/FOREIGN KEY/);
    db.prepare("DELETE FROM tasks WHERE id = ?").run(child);
    expect(() => db.prepare("DELETE FROM tasks WHERE id = ?").run(parent)).not.toThrow();
  });

  it("cascades a task's sessions and checkpoints on delete", () => {
    const t = addTask("t");
    addSession("s1", t);
    db.prepare("INSERT INTO checkpoints (task_id, session_id) VALUES (?, 's1')").run(t);
    db.prepare("DELETE FROM tasks WHERE id = ?").run(t);
    expect(db.prepare("SELECT count(*) n FROM sessions").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM checkpoints").get()).toEqual({ n: 0 });
  });

  it("makes checkpoints immutable and requires JSON arrays", () => {
    const t = addTask("t");
    const id = db
      .prepare("INSERT INTO checkpoints (task_id, completed) VALUES (?, ?)")
      .run(t, JSON.stringify(["did a thing"])).lastInsertRowid;
    expect(() => db.prepare("UPDATE checkpoints SET notes = 'x' WHERE id = ?").run(id)).toThrow(
      /immutable/,
    );
    expect(() =>
      db.prepare("INSERT INTO checkpoints (task_id, completed) VALUES (?, ?)").run(t, '"nope"'),
    ).toThrow(/CHECK/);
  });

  it("rejects invalid enum values and blank titles", () => {
    expect(() =>
      db.prepare("INSERT INTO tasks (goal_id, title, lifecycle) VALUES (?, 't', 'done')").run(goal),
    ).toThrow(/CHECK/);
    expect(() => addSession("s1", addTask("t"), "busy")).toThrow(/CHECK/);
    expect(() => addTask("   ")).toThrow(/CHECK/);
    const parent = addTask("p");
    const child = addTask("c", parent);
    expect(() =>
      db
        .prepare(
          "INSERT INTO handoffs (child_task_id, parent_task_id, outcome, summary) VALUES (?, ?, 'ok', 's')",
        )
        .run(child, parent),
    ).toThrow(/CHECK/);
  });
});

describe("concurrent first open", () => {
  it("several processes opening a fresh DB at once all succeed, migrating once", async () => {
    const repo = tempRepo();
    try {
      const path = resolveDbPath(repo.dir);
      const script = `import { openDb } from "./src/core/db.ts"; const d = openDb(process.argv[1]); d.prepare("INSERT INTO goals (title) VALUES ('g')").run(); d.close();`;
      const run = () =>
        new Promise<void>((resolve, reject) =>
          execFile(
            process.execPath,
            ["--import", "tsx", "--input-type=module", "-e", script, path],
            (err, _out, stderr) => (err ? reject(new Error(stderr || String(err))) : resolve()),
          ),
        );
      await Promise.all(Array.from({ length: 6 }, run));
      const db = openDb(path);
      expect(db.prepare("SELECT count(*) n FROM goals").get()).toEqual({ n: 6 });
      expect(db.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
      db.close();
    } finally {
      repo.cleanup();
    }
  }, 20_000);
});
