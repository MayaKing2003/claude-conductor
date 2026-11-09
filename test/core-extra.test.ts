// In-process tests for core paths otherwise exercised only through CLI subprocesses.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  endSession,
  findResumableConversation,
  getSession,
  killPane,
  listCheckpoints,
  migrate,
  openDb,
  reconcileSessions,
  saveCheckpoint,
  setSessionPane,
  setTranscriptPath,
  startSession,
} from "../src/core";
import { tempRepo } from "./helpers";

let db: Db;
let taskId: number;
beforeEach(() => {
  db = openDb(":memory:");
  taskId = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "t" }).id;
});
afterEach(() => db.close());

describe("migrate", () => {
  it("rolls back a failing migration and leaves the version unchanged", () => {
    const raw = new Database(":memory:");
    const migrations = ["CREATE TABLE a (x)", "CREATE TABLE b (x); CREATE TABLE a (y)"];
    expect(() => migrate(raw, migrations)).toThrow(/already exists/);
    expect(raw.pragma("user_version", { simple: true })).toBe(1);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined();
    raw.close();
  });
});

describe("listCheckpoints", () => {
  it("returns newest first, limited", () => {
    for (const step of ["a", "b", "c"]) saveCheckpoint(db, { taskId, nextSteps: [step] });
    expect(listCheckpoints(db, taskId, 2).map((c) => c.nextSteps[0])).toEqual(["c", "b"]);
  });
});

describe("findResumableConversation", () => {
  it("picks the newest session whose transcript still exists", () => {
    const repo = tempRepo();
    try {
      const a = startSession(db, { taskId, cwd: "/r" });
      const keep = join(repo.root, "a.jsonl");
      writeFileSync(keep, "{}");
      setTranscriptPath(db, a.id, keep);
      endSession(db, a.id, "x");
      const b = startSession(db, { taskId, cwd: "/r" });
      setTranscriptPath(db, b.id, join(repo.root, "gone.jsonl"));
      endSession(db, b.id, "x");
      expect(findResumableConversation(db, taskId)).toBe(a.claudeSessionId);
      expect(findResumableConversation(db, 999)).toBeUndefined();
    } finally {
      repo.cleanup();
    }
  });
});

describe("reconcileSessions", () => {
  const socket = `tam-test-${process.pid}-${Date.now()}`;
  const tmux = (...a: string[]) =>
    execFileSync("tmux", ["-L", socket, ...a], { encoding: "utf8" }).trim();
  beforeEach(() => vi.stubEnv("TAM_TMUX_SOCKET", socket));
  afterEach(() => {
    vi.unstubAllEnvs();
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
  });

  it("does nothing when the tmux server isn't running", () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    setSessionPane(db, s.id, "%999");
    expect(reconcileSessions(db)).toEqual([]);
    expect(getSession(db, s.id).status).toBe("starting");
  });

  it("stops live sessions whose pane is gone, and only those", () => {
    tmux("new-session", "-d", "-s", "x");
    const livePane = tmux("display", "-p", "-t", "x", "#{pane_id}");
    const other = createTask(db, { goalId: 1, title: "u" }).id;
    const alive = startSession(db, { taskId, cwd: "/r" });
    setSessionPane(db, alive.id, livePane);
    const dead = startSession(db, { taskId: other, cwd: "/r" });
    setSessionPane(db, dead.id, "%999");
    const noPane = startSession(db, {
      taskId: createTask(db, { goalId: 1, title: "v" }).id,
      cwd: "/r",
    });

    expect(reconcileSessions(db)).toEqual([dead.id]);
    expect(getSession(db, dead.id)).toMatchObject({ status: "stopped", exitReason: "pane gone" });
    expect(getSession(db, alive.id).status).toBe("starting");
    expect(getSession(db, noPane.id).status).toBe("starting"); // launch in progress
    killPane("%999"); // gone panes are fine
  });
});
