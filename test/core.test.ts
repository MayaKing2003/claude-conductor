import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  deleteTask,
  endSession,
  getActiveSession,
  getLatestCheckpoint,
  getLatestSession,
  getTask,
  listHandoffs,
  listSessions,
  listTasks,
  openDb,
  recordSessionStatus,
  saveCheckpoint,
  setTaskLifecycle,
  startSession,
  submitHandoff,
  TamError,
  takeUndeliveredHandoffs,
  toTamError,
} from "../src/core";

let db: Db;
let goalId: number;
beforeEach(() => {
  db = openDb(":memory:");
  goalId = createGoal(db, { title: "Ship OAuth" }).id;
});
afterEach(() => db.close());

/** Assert `fn` throws a TamError with `code`. */
function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(TamError);
    expect((err as TamError).code).toBe(code);
    return err as TamError;
  }
  throw new Error(`expected ${code}, nothing was thrown`);
}

describe("goals and tasks", () => {
  it("creates and lists tasks, hiding archived by default", () => {
    const a = createTask(db, { goalId, title: "  login page  ", instructions: "build it" });
    expect(a).toMatchObject({ title: "login page", lifecycle: "open", parentTaskId: null });
    const b = createTask(db, { goalId, title: "tests" });
    setTaskLifecycle(db, b.id, "archived");
    expect(listTasks(db).map((t) => t.id)).toEqual([a.id]);
    expect(listTasks(db, { lifecycles: ["archived"] }).map((t) => t.id)).toEqual([b.id]);
  });

  it("validates input with Zod and maps it to INVALID_INPUT", () => {
    const err = expectCode(() => {
      try {
        createTask(db, { goalId, title: "" });
      } catch (e) {
        throw toTamError(e);
      }
    }, "INVALID_INPUT");
    expect(err.message).toMatch(/title/);
  });

  it("reports missing goals and parents as NOT_FOUND with a hint", () => {
    const err = expectCode(() => createTask(db, { goalId: 999, title: "x" }), "NOT_FOUND");
    expect(err.hint).toBeTruthy();
    expectCode(() => createTask(db, { goalId, title: "x", parentTaskId: 999 }), "NOT_FOUND");
  });

  it("requires a child to share its parent's goal", () => {
    const parent = createTask(db, { goalId, title: "p" });
    const other = createGoal(db, { title: "other" }).id;
    expectCode(
      () => createTask(db, { goalId: other, title: "c", parentTaskId: parent.id }),
      "INVALID_INPUT",
    );
  });

  it("refuses to delete a task with children", () => {
    const parent = createTask(db, { goalId, title: "p" });
    const child = createTask(db, { goalId, title: "c", parentTaskId: parent.id });
    expectCode(() => deleteTask(db, parent.id), "HAS_CHILDREN");
    deleteTask(db, child.id);
    deleteTask(db, parent.id);
    expect(listTasks(db)).toEqual([]);
  });

  it("refuses to close or delete a task with a live session unless forced", () => {
    const t = createTask(db, { goalId, title: "t" });
    const s = startSession(db, { taskId: t.id, cwd: "/repo" });
    expectCode(() => setTaskLifecycle(db, t.id, "closed"), "CONFLICT");
    expectCode(() => deleteTask(db, t.id), "CONFLICT");
    setTaskLifecycle(db, t.id, "closed", { force: true });
    expect(getTask(db, t.id).lifecycle).toBe("closed");
    expect(listSessions(db, { taskId: t.id })[0]).toMatchObject({
      id: s.id,
      status: "stopped",
      exitReason: "task closed",
    });
  });
});

describe("sessions", () => {
  it("allows one live session per task and reports CONFLICT", () => {
    const t = createTask(db, { goalId, title: "t" });
    const s1 = startSession(db, { taskId: t.id, cwd: "/repo" });
    expect(s1.status).toBe("starting");
    expect(s1.claudeSessionId).not.toBe(s1.id);
    const err = expectCode(() => startSession(db, { taskId: t.id, cwd: "/repo" }), "CONFLICT");
    expect(err.message).toContain(s1.id);
    endSession(db, s1.id, "exit");
    const s2 = startSession(db, {
      taskId: t.id,
      cwd: "/repo",
      claudeSessionId: s1.claudeSessionId,
    });
    expect(s2.id).not.toBe(s1.id);
    expect(s2.claudeSessionId).toBe(s1.claudeSessionId);
    expect(getActiveSession(db, t.id)?.id).toBe(s2.id);
    expect(getLatestSession(db, t.id)?.id).toBe(s2.id);
  });

  it("won't start a session on a closed task", () => {
    const t = createTask(db, { goalId, title: "t" });
    setTaskLifecycle(db, t.id, "closed");
    expectCode(() => startSession(db, { taskId: t.id, cwd: "/repo" }), "NOT_OPEN");
  });

  it("ignores status events once a session has stopped", () => {
    const t = createTask(db, { goalId, title: "t" });
    const s = startSession(db, { taskId: t.id, cwd: "/repo" });
    expect(recordSessionStatus(db, s.id, "working")).toBe(true);
    expect(recordSessionStatus(db, s.id, "waiting")).toBe(true);
    expect(endSession(db, s.id, "logout")).toBe(true);
    expect(endSession(db, s.id, "again")).toBe(false);
    expect(recordSessionStatus(db, s.id, "working")).toBe(false);
    expect(listSessions(db)[0]).toMatchObject({ status: "stopped", exitReason: "logout" });
    expect(recordSessionStatus(db, "no-such-session", "idle")).toBe(false);
  });
});

describe("checkpoints", () => {
  it("saves structured content with defaults and git state; latest wins", () => {
    const t = createTask(db, { goalId, title: "t" });
    const s = startSession(db, { taskId: t.id, cwd: "/repo" });
    saveCheckpoint(db, { taskId: t.id, completed: ["first"] });
    const cp = saveCheckpoint(db, {
      taskId: t.id,
      sessionId: s.id,
      completed: ["login form"],
      decisions: ["use PKCE"],
      verification: [{ command: "npm test", result: "passed" }],
      nextSteps: ["callback route"],
      git: { branch: "main", commit: "abc123", dirty: true },
    });
    expect(cp).toMatchObject({
      kind: "manual",
      blockers: [],
      verification: [{ command: "npm test", result: "passed" }],
      git: { branch: "main", commit: "abc123", dirty: true },
    });
    expect(getLatestCheckpoint(db, t.id)?.id).toBe(cp.id);
  });

  it("rejects a session from another task and bad verification results", () => {
    const a = createTask(db, { goalId, title: "a" });
    const b = createTask(db, { goalId, title: "b" });
    const s = startSession(db, { taskId: a.id, cwd: "/repo" });
    expectCode(() => saveCheckpoint(db, { taskId: b.id, sessionId: s.id }), "INVALID_INPUT");
    expect(() =>
      saveCheckpoint(db, {
        taskId: a.id,
        // @ts-expect-error invalid on purpose
        verification: [{ command: "npm test", result: "ok" }],
      }),
    ).toThrow();
  });
});

describe("handoffs", () => {
  it("delivers a child's handoff to its parent exactly once", () => {
    const parent = createTask(db, { goalId, title: "p" });
    const child = createTask(db, { goalId, title: "c", parentTaskId: parent.id });
    const cp = saveCheckpoint(db, { taskId: child.id, completed: ["tests"] });
    const h = submitHandoff(db, {
      childTaskId: child.id,
      outcome: "completed",
      summary: "added 12 tests",
      checkpointId: cp.id,
      git: { branch: "tam/c", commit: "def456" },
    });
    expect(h).toMatchObject({ parentTaskId: parent.id, deliveredAt: null, gitBranch: "tam/c" });
    expect(listHandoffs(db, parent.id)).toHaveLength(1);
    expect(listHandoffs(db, parent.id)).toHaveLength(1); // listing doesn't mark delivered
    expect(takeUndeliveredHandoffs(db, parent.id).map((x) => x.id)).toEqual([h.id]);
    expect(takeUndeliveredHandoffs(db, parent.id)).toEqual([]);
    expect(listHandoffs(db, parent.id)).toEqual([]);
    expect(listHandoffs(db, parent.id, { unreadOnly: false })[0]?.deliveredAt).toBeTruthy();
  });

  it("rejects handoffs from top-level tasks and foreign checkpoints", () => {
    const parent = createTask(db, { goalId, title: "p" });
    const child = createTask(db, { goalId, title: "c", parentTaskId: parent.id });
    expectCode(
      () => submitHandoff(db, { childTaskId: parent.id, outcome: "completed", summary: "x" }),
      "NO_PARENT",
    );
    const foreign = saveCheckpoint(db, { taskId: parent.id });
    expectCode(
      () =>
        submitHandoff(db, {
          childTaskId: child.id,
          outcome: "blocked",
          summary: "x",
          checkpointId: foreign.id,
        }),
      "INVALID_INPUT",
    );
  });
});
