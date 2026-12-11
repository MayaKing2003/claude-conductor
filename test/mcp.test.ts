import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createGoal,
  createTask,
  type Db,
  openDb,
  resolveDbPath,
  startSession,
  TamError,
} from "../src/core";
import { contextFromEnv, defineTool, registerTools } from "../src/mcp";
import { tempRepo } from "./helpers";
import { call, memoryClient, stdioClient } from "./mcp-helpers";

registerTools(
  defineTool({
    name: "test_echo",
    description: "echo",
    input: { n: z.number().int() },
    run: (ctx, { n }) => ({ n, taskId: ctx.taskId }),
  }),
  defineTool({
    name: "test_fail",
    description: "fail",
    input: {},
    run: () => {
      throw new TamError("CONFLICT", "nope", "try later");
    },
  }),
);

describe("MCP server", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it("runs tools with the session's task and returns JSON", async () => {
    const client = await memoryClient({ db, dbPath: ":memory:", taskId: 7, sessionId: "s" });
    expect(await call(client, "test_echo", { n: 3 })).toEqual({
      isError: false,
      data: { n: 3, taskId: 7 },
    });
  });

  it("returns TamErrors as tool errors with code and hint", async () => {
    const client = await memoryClient({ db, dbPath: ":memory:", taskId: 7, sessionId: "s" });
    expect(await call(client, "test_fail")).toEqual({
      isError: true,
      data: { error: { code: "CONFLICT", message: "nope", hint: "try later" } },
    });
  });

  it("requires its environment", () => {
    expect(() => contextFromEnv({})).toThrow(/TAM_DB, TAM_TASK_ID and TAM_SESSION_ID/);
    expect(contextFromEnv({ TAM_DB: "/x", TAM_TASK_ID: "2", TAM_SESSION_ID: "s" })).toEqual({
      dbPath: "/x",
      taskId: 2,
      sessionId: "s",
    });
  });
});

describe("tam mcp (stdio)", () => {
  it("serves as 'tandem' for the session in its environment", async () => {
    const repo = tempRepo();
    try {
      const dbPath = resolveDbPath(repo.dir);
      const fileDb = openDb(dbPath);
      const t = createTask(fileDb, { goalId: createGoal(fileDb, { title: "g" }).id, title: "t" });
      const s = startSession(fileDb, { taskId: t.id, cwd: repo.dir });
      fileDb.close();
      const client = await stdioClient({
        TAM_DB: dbPath,
        TAM_TASK_ID: String(t.id),
        TAM_SESSION_ID: s.id,
      });
      expect(client.getServerVersion()?.name).toBe("tandem");
      const { tools } = await client.listTools();
      expect(tools.map((x) => x.name)).toContain("save_checkpoint");
      await client.close();
    } finally {
      repo.cleanup();
    }
  }, 20_000);
});
