import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  getActiveSession,
  getTask,
  getTaskContext,
  openDb,
  resolveDbPath,
  shQuote,
  startSession,
} from "../src/core";
import type { ToolContext } from "../src/mcp";
import { git, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
let repo: ReturnType<typeof tempRepo>;
let db: Db;
let ctx: ToolContext;
let socket: string;
let out: string;

beforeEach(() => {
  repo = tempRepo();
  socket = `tam-test-${process.pid}-${Date.now()}`;
  out = join(repo.root, "fake.json");
  vi.stubEnv("TAM_TMUX_SOCKET", socket);
  vi.stubEnv(
    "TAM_AGENT_CMD",
    `FAKE_OUT=${shQuote(out)} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
  );
  const dbPath = resolveDbPath(repo.dir);
  db = openDb(dbPath);
  const parent = createTask(db, {
    goalId: createGoal(db, { title: "Ship OAuth" }).id,
    title: "Login page",
  });
  const s = startSession(db, { taskId: parent.id, cwd: repo.dir });
  ctx = { db, dbPath, taskId: parent.id, sessionId: s.id };
});
afterEach(() => {
  vi.unstubAllEnvs();
  try {
    execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
  } catch {}
  db.close();
  repo.cleanup();
});

describe("delegate_task tool", () => {
  it("creates a child task + worktree and starts its agent working there", async () => {
    writeFileSync(join(repo.dir, "dirty.txt"), "uncommitted");
    const client = await memoryClient(ctx);
    const r = await call(client, "delegate_task", {
      title: "Write callback tests",
      instructions: "Add tests for the OAuth callback route.",
      relevantFiles: ["src/callback.ts"],
    });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({
      childTaskId: 2,
      branch: "tandem/2-write-callback-tests",
      baseRef: git(repo.dir, "rev-parse", "HEAD"),
    });
    expect(r.data.warnings[0]).toMatch(/uncommitted/);

    const child = getTask(db, r.data.childTaskId);
    expect(child).toMatchObject({ parentTaskId: 1, goalId: 1, worktreePath: r.data.worktreePath });
    expect(child.instructions).toContain("Relevant files:\n- src/callback.ts");
    const session = getActiveSession(db, child.id);
    expect(session).toMatchObject({ id: r.data.sessionId, cwd: r.data.worktreePath });

    for (let i = 0; i < 100 && !existsSync(out); i++)
      await new Promise((res) => setTimeout(res, 50));
    const fake = JSON.parse(readFileSync(out, "utf8"));
    expect(fake.cwd).toBe(r.data.worktreePath);
    expect(fake.env.TAM_TASK_ID).toBe(String(child.id));
    expect(fake.argv.at(-2)).toBe("--");
    expect(fake.argv.at(-1)).toContain(
      'Start on your delegated tandem task "Write callback tests"',
    );

    // the child's brief tells it about the parent and how to hand off
    const brief = getTaskContext(db, child.id).brief;
    expect(brief).toContain("Delegated by parent task #1: Login page");
    expect(brief).toContain("call submit_handoff");
    // the parent sees its child
    expect(getTaskContext(db, 1).brief).toContain("## Child tasks\n- #2 Write callback tests");
  });

  it("allows at most four running subtasks per parent", async () => {
    const client = await memoryClient(ctx);
    for (let i = 1; i <= 4; i++) {
      const r = await call(client, "delegate_task", { title: `part ${i}`, instructions: "do it" });
      expect(r.isError).toBe(false);
    }
    const fifth = await call(client, "delegate_task", { title: "part 5", instructions: "do it" });
    expect(fifth.isError).toBe(true);
    expect(fifth.data.error.code).toBe("LIMIT");
    // one that waits for an earlier subtask doesn't start yet, so it's allowed
    const queued = await call(client, "delegate_task", {
      title: "part 5",
      instructions: "do it",
      after: [2],
    });
    expect(queued.isError).toBe(false);
    // when one stops, there's room again
    db.prepare("UPDATE sessions SET status = 'stopped' WHERE task_id = 2").run();
    const r = await call(client, "delegate_task", { title: "part 6", instructions: "do it" });
    expect(r.isError).toBe(false);
  });

  it("rejects missing instructions and closed parents", async () => {
    const client = await memoryClient(ctx);
    expect(
      (await client.callTool({ name: "delegate_task", arguments: { title: "x" } })).isError,
    ).toBe(true);
    const closedParent = createTask(db, { goalId: 1, title: "old" });
    db.prepare("UPDATE tasks SET lifecycle = 'closed' WHERE id = ?").run(closedParent.id);
    const s = startSession(db, {
      taskId: createTask(db, { goalId: 1, title: "y" }).id,
      cwd: repo.dir,
    });
    const other = await memoryClient({ ...ctx, taskId: closedParent.id, sessionId: s.id });
    const r = await call(other, "delegate_task", { title: "x", instructions: "y" });
    expect(r.data.error.code).toBe("NOT_OPEN");
  });
});
