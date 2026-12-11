import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  createWorktree,
  type Db,
  getCheckpoint,
  listHandoffs,
  openDb,
  resolveDbPath,
  startSession,
} from "../src/core";
import type { ToolContext } from "../src/mcp";
import { git, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

let repo: ReturnType<typeof tempRepo>;
let db: Db;
let childCtx: ToolContext;
let wt: string;
beforeEach(() => {
  repo = tempRepo();
  const dbPath = resolveDbPath(repo.dir);
  db = openDb(dbPath);
  const goalId = createGoal(db, { title: "g" }).id;
  const parent = createTask(db, { goalId, title: "Login page" });
  const child = createTask(db, { goalId, title: "tests", parentTaskId: parent.id });
  wt = createWorktree(db, child.id, { parentCwd: repo.dir }).path;
  const s = startSession(db, { taskId: child.id, cwd: wt });
  childCtx = { db, dbPath, taskId: child.id, sessionId: s.id };
});
afterEach(() => {
  db.close();
  repo.cleanup();
});

describe("list_handoffs tool", () => {
  it("lists unread results for the parent without marking them delivered", async () => {
    await call(await memoryClient(childCtx), "submit_handoff", {
      outcome: "blocked",
      summary: "needs a decision on the API",
    });
    const ps = startSession(db, { taskId: 1, cwd: repo.dir });
    const parent = await memoryClient({ ...childCtx, taskId: 1, sessionId: ps.id });
    const r = await call(parent, "list_handoffs");
    expect(r.isError).toBe(false);
    expect(r.data).toHaveLength(1);
    expect(r.data[0]).toMatchObject({ childTaskId: 2, childTitle: "tests", outcome: "blocked" });
    expect(listHandoffs(db, 1)).toHaveLength(1); // still undelivered
    db.prepare("UPDATE handoffs SET delivered_at = datetime('now')").run();
    expect((await call(parent, "list_handoffs")).data).toHaveLength(0);
    expect((await call(parent, "list_handoffs", { unreadOnly: false })).data).toHaveLength(1);
  });
});

describe("submit_handoff tool", () => {
  it("records the outcome with the child's branch and commit, plus an optional checkpoint", async () => {
    writeFileSync(join(wt, "callback.test.ts"), "test");
    git(wt, "add", ".");
    git(wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "tests");
    const client = await memoryClient(childCtx);
    const r = await call(client, "submit_handoff", {
      outcome: "completed",
      summary: "Added callback tests; all pass.",
      checkpoint: {
        completed: ["callback tests"],
        verification: [{ command: "npm test", result: "passed" }],
      },
    });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({
      branch: "tandem/2-tests",
      commit: git(wt, "rev-parse", "HEAD"),
      warnings: [],
    });
    const [h] = listHandoffs(db, 1);
    expect(h).toMatchObject({
      childTaskId: 2,
      outcome: "completed",
      checkpointId: r.data.checkpointId,
    });
    expect(getCheckpoint(db, r.data.checkpointId)?.verification[0]?.result).toBe("passed");
  });

  it("warns when completed work is left uncommitted", async () => {
    writeFileSync(join(wt, "wip.ts"), "x");
    const r = await call(await memoryClient(childCtx), "submit_handoff", {
      outcome: "completed",
      summary: "done",
    });
    expect(r.data.warnings[0]).toMatch(/uncommitted/);
  });

  it("refuses for a task that wasn't delegated", async () => {
    const s = startSession(db, { taskId: 1, cwd: repo.dir });
    const r = await call(
      await memoryClient({ ...childCtx, taskId: 1, sessionId: s.id }),
      "submit_handoff",
      {
        outcome: "blocked",
        summary: "x",
      },
    );
    expect(r.data.error.code).toBe("NO_PARENT");
    expect(listHandoffs(db, 1)).toEqual([]);
  });
});
