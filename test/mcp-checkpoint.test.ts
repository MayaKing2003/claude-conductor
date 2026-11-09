import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  getLatestCheckpoint,
  gitState,
  openDb,
  startSession,
} from "../src/core";
import type { ToolContext } from "../src/mcp";
import { git, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

describe("gitState", () => {
  it("reports branch, commit and dirtiness; nulls when unknown", () => {
    const repo = tempRepo();
    try {
      const head = git(repo.dir, "rev-parse", "HEAD");
      expect(gitState(repo.dir)).toEqual({ branch: "main", commit: head, dirty: false });
      writeFileSync(join(repo.dir, "x.txt"), "x");
      expect(gitState(repo.dir).dirty).toBe(true);
      git(repo.dir, "checkout", "-q", "--detach");
      expect(gitState(repo.dir).branch).toBeNull();
      expect(gitState(repo.root)).toEqual({ branch: null, commit: null, dirty: null });
    } finally {
      repo.cleanup();
    }
  });
});

describe("save_checkpoint tool", () => {
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  let ctx: ToolContext;
  beforeEach(() => {
    repo = tempRepo();
    db = openDb(":memory:");
    const t = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "t" });
    const s = startSession(db, { taskId: t.id, cwd: repo.dir });
    ctx = { db, dbPath: ":memory:", taskId: t.id, sessionId: s.id };
  });
  afterEach(() => {
    db.close();
    repo.cleanup();
  });

  it("stores structured content plus git state for the session's task", async () => {
    writeFileSync(join(repo.dir, "wip.ts"), "// wip");
    const client = await memoryClient(ctx);
    const r = await call(client, "save_checkpoint", {
      completed: ["login form"],
      decisions: ["PKCE over implicit flow"],
      verification: [{ command: "npm test", result: "passed" }],
      nextSteps: ["callback route", "tests"],
    });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ checkpointId: 1, git: { branch: "main", dirty: true } });

    const cp = getLatestCheckpoint(db, ctx.taskId);
    expect(cp).toMatchObject({
      sessionId: ctx.sessionId,
      kind: "manual",
      completed: ["login form"],
      blockers: [],
      nextSteps: ["callback route", "tests"],
      git: { branch: "main", dirty: true },
    });
  });

  it("rejects invalid input without saving", async () => {
    const client = await memoryClient(ctx);
    const r = await client.callTool({
      name: "save_checkpoint",
      arguments: { verification: [{ command: "npm test", result: "ok" }] },
    });
    expect(r.isError).toBe(true);
    expect(getLatestCheckpoint(db, ctx.taskId)).toBeUndefined();
  });

  it("is listed with a schema describing its fields", async () => {
    const client = await memoryClient(ctx);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "save_checkpoint");
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["completed", "decisions", "verification", "blockers", "nextSteps"]),
    );
  });
});
