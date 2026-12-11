import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  endSession,
  formatDuration,
  getTaskHistory,
  historyEntries,
  openDb,
  openRepoDb,
  recordSessionStatus,
  saveCheckpoint,
  setTaskLifecycle,
  startSession,
  submitHandoff,
} from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

/** Parent #1 with child #2 and grandchild #3; one ended + one live session on #1. */
function seed(db: Db) {
  const g = createGoal(db, { title: "g" }).id;
  const parent = createTask(db, { goalId: g, title: "parent" });
  const child = createTask(db, { goalId: g, title: "child", parentTaskId: parent.id });
  const grandchild = createTask(db, { goalId: g, title: "grandchild", parentTaskId: child.id });
  const s1 = startSession(db, { taskId: parent.id, cwd: "/r" });
  saveCheckpoint(db, {
    taskId: parent.id,
    sessionId: s1.id,
    completed: ["wrote login", "wired route"],
    nextSteps: ["add tests"],
  });
  endSession(db, s1.id, "pane gone");
  const s2 = startSession(db, { taskId: parent.id, cwd: "/r" });
  recordSessionStatus(db, s2.id, "working");
  submitHandoff(db, { childTaskId: child.id, outcome: "completed", summary: "tests pass" });
  setTaskLifecycle(db, child.id, "closed");
  // Pin timestamps so ordering is checkable (checkpoints are immutable; others aren't).
  db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", 1);
  db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run("2026-01-01T00:05:00.000Z", 2);
  db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run("2026-01-01T00:06:00.000Z", 3);
  db.prepare("UPDATE sessions SET started_at = ?, ended_at = ? WHERE id = ?").run(
    "2026-01-01T00:01:00.000Z",
    "2026-01-01T00:13:00.000Z",
    s1.id,
  );
  db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run(
    "2026-01-01T00:20:00.000Z",
    s2.id,
  );
  return { parent, child, grandchild, s1, s2 };
}

describe("task history", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it("collects ended and live sessions, checkpoints, and handoffs down the subtask tree", () => {
    seed(db);
    const h = getTaskHistory(db, 1);
    expect(h.sessions.map((s) => s.status)).toEqual(["stopped", "working"]);
    expect(h.checkpoints).toHaveLength(1);
    expect(h.children.map((c) => c.task.id)).toEqual([2]);
    expect(h.children[0]?.task.lifecycle).toBe("closed"); // closed subtasks are included
    expect(h.children[0]?.handoffs.map((x) => x.summary)).toEqual(["tests pass"]);
    expect(h.children[0]?.children.map((c) => c.task.id)).toEqual([3]);
  });

  it("orders entries by time, interleaving subtasks with their depth", () => {
    seed(db);
    const now = "2026-01-01T00:30:00.000Z";
    const es = historyEntries(getTaskHistory(db, 1), now);
    const head = es.slice(0, 5).map((e) => [e.taskId, e.depth, e.kind]);
    expect(head).toEqual([
      [1, 0, "created"],
      [1, 0, "session-start"],
      [2, 1, "created"],
      [3, 2, "created"],
      [1, 0, "session-end"],
    ]);
    const ended = es.find((e) => e.kind === "session-end");
    expect(ended?.text).toBe("session 1 ended after 12m (pane gone)");
    const live = es.find((e) => e.kind === "live");
    expect(live?.text).toBe("session 2 running 10m, now working");
    expect(es.find((e) => e.kind === "checkpoint")?.text).toBe(
      "checkpoint: wrote login (+1) · next: add tests",
    );
    expect(es.find((e) => e.kind === "handoff")).toMatchObject({
      taskId: 2,
      depth: 1,
      text: "handed off to #1: completed — tests pass",
    });
    const times = es.map((e) => e.at);
    expect([...times].sort()).toEqual(times);
  });

  it("formats durations", () => {
    const t = (s: number) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
    expect(formatDuration(t(0), t(42))).toBe("42s");
    expect(formatDuration(t(0), t(5 * 60))).toBe("5m");
    expect(formatDuration(t(0), t(72 * 60))).toBe("1h 12m");
    expect(formatDuration(t(0), t(2 * 3600))).toBe("2h");
    expect(formatDuration(t(0), t(51 * 3600))).toBe("2d 3h");
    expect(formatDuration(t(10), t(0))).toBe("0s");
  });

  it("fails for an unknown task", () => {
    expect(() => getTaskHistory(db, 9)).toThrow(/task 9 not found/);
  });
});

describe("tandem history / tandem session list", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
    const db = openRepoDb(repo.dir);
    seed(db);
    db.close();
  });
  afterEach(() => repo.cleanup());

  it("prints a timeline for the task and its subtasks", () => {
    const r = runTam(repo.dir, ["history", "1"]);
    expect(r.code).toBe(0);
    const [header, ...lines] = r.stdout.trimEnd().split("\n");
    expect(header).toMatch(/^#1 parent · open · 2 sessions · \d+.* agent time · 2 subtasks$/);
    expect(lines[0]).toMatch(/^ {2}\d\d-\d\d \d\d:\d\d {2}\+ #1 {2}created: parent$/);
    expect(r.stdout).toMatch(/ {4}\+ #2 {2}subtask created: child/);
    expect(r.stdout).toMatch(/ {6}\+ #3 {2}subtask created: grandchild/);
    expect(r.stdout).toContain("■ #1  session 1 ended after 12m (pane gone)");
    expect(r.stdout).toContain("↩ #2  handed off to #1: completed — tests pass");
  });

  it("returns the structured history with --json", () => {
    const { code, data } = tamJson(repo.dir, ["history", "1"]);
    expect(code).toBe(0);
    expect(data.history.children[0].handoffs[0]).toMatchObject({ outcome: "completed" });
    expect(data.entries.length).toBeGreaterThan(5);
    expect(tamJson(repo.dir, ["history", "7"]).data.error.code).toBe("NOT_FOUND");
  });

  it("lists live and ended sessions side by side", () => {
    const live = runTam(repo.dir, ["session", "list"]).stdout.trimEnd().split("\n");
    expect(live).toHaveLength(1);
    expect(live[0]).toMatch(/^● working +#1 parent {2}· started .*, for .*, pane - · /);
    const all = runTam(repo.dir, ["session", "list", "--all"]).stdout;
    expect(all).toMatch(/^■ ended +#1 parent {2}· started .*, ran 12m, pane gone · /m);
    expect(tamJson(repo.dir, ["session", "list"]).data[0]).toMatchObject({
      status: "working",
      taskTitle: "parent",
    });
  });
});
