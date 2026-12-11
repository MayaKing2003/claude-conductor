import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  getTaskContext,
  openDb,
  saveCheckpoint,
  setTaskWorktree,
  startSession,
  submitHandoff,
} from "../src/core";
import { call, memoryClient } from "./mcp-helpers";

let db: Db;
let goalId: number;
beforeEach(() => {
  db = openDb(":memory:");
  goalId = createGoal(db, { title: "Ship OAuth" }).id;
});
afterEach(() => db.close());

describe("task brief", () => {
  it("says a task with no checkpoint is starting fresh", () => {
    const t = createTask(db, { goalId, title: "Login page", instructions: "Build the form." });
    const { brief, latestCheckpoint } = getTaskContext(db, t.id);
    expect(latestCheckpoint).toBeNull();
    expect(brief).toBe(
      [
        "# tandem task #1: Login page",
        "Goal: Ship OAuth",
        "",
        "## Instructions",
        "Build the form.",
        "",
        "No checkpoint yet: this task is starting fresh.",
      ].join("\n"),
    );
  });

  it("summarizes the latest checkpoint, children and unread handoffs", () => {
    const parent = createTask(db, { goalId, title: "Login page" });
    saveCheckpoint(db, { taskId: parent.id, completed: ["old"] });
    saveCheckpoint(db, {
      taskId: parent.id,
      completed: ["form markup"],
      decisions: ["PKCE"],
      verification: [
        { command: "npm test", result: "passed" },
        { command: "npm run e2e", result: "not_run", note: "no browser" },
      ],
      blockers: [],
      nextSteps: ["callback route", "tests"],
      git: { branch: "main", commit: "abcdef1234", dirty: true },
    });
    const child = createTask(db, { goalId, title: "Write tests", parentTaskId: parent.id });
    startSession(db, { taskId: child.id, cwd: "/wt" });
    submitHandoff(db, {
      childTaskId: child.id,
      outcome: "completed",
      summary: "12 tests added",
      git: { branch: "tandem/2-write-tests", commit: "1234567890" },
    });

    const { brief, pendingHandoffs } = getTaskContext(db, parent.id);
    expect(pendingHandoffs).toHaveLength(1);
    expect(brief).toContain("branch main @ abcdef1 with uncommitted changes");
    expect(brief).toContain("Completed:\n- form markup");
    expect(brief).not.toContain("old");
    expect(brief).toContain("- `npm run e2e`: not run (no browser)");
    expect(brief).not.toContain("Blockers");
    expect(brief).toContain("Next steps:\n1. callback route\n2. tests");
    expect(brief).toContain(
      '- Child #2 "Write tests" — completed (tandem/2-write-tests @ 1234567): 12 tests added',
    );
    expect(brief).toContain("## Child tasks\n- #2 Write tests [starting]");
    // reading context doesn't deliver the handoff
    expect(getTaskContext(db, parent.id).pendingHandoffs).toHaveLength(1);
  });

  it("describes a child's parent and worktree", () => {
    const parent = createTask(db, { goalId, title: "Login page" });
    const child = createTask(db, { goalId, title: "Write tests", parentTaskId: parent.id });
    setTaskWorktree(db, child.id, {
      branch: "tandem/2-write-tests",
      worktreePath: "/repo/.tam/wt/2",
      baseRef: "abcdef1234",
    });
    const ctx = getTaskContext(db, child.id);
    expect(ctx.parent).toEqual({ id: parent.id, title: "Login page" });
    expect(ctx.brief).toContain("Delegated by parent task #1: Login page");
    expect(ctx.brief).toContain(
      "Worktree: /repo/.tam/wt/2 (branch tandem/2-write-tests, from abcdef1)",
    );
  });
});

describe("get_task_context tool", () => {
  it("returns the context for the server's task", async () => {
    const t = createTask(db, { goalId, title: "Login page" });
    const s = startSession(db, { taskId: t.id, cwd: "/r" });
    saveCheckpoint(db, { taskId: t.id, nextSteps: ["callback"] });
    const client = await memoryClient({ db, dbPath: ":memory:", taskId: t.id, sessionId: s.id });
    const r = await call(client, "get_task_context");
    expect(r.isError).toBe(false);
    expect(r.data.task.id).toBe(t.id);
    expect(r.data.latestCheckpoint.nextSteps).toEqual(["callback"]);
    expect(r.data.brief).toContain("1. callback");
  });
});
