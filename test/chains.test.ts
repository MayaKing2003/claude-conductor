import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  createGoal,
  createTask,
  type Db,
  dependenciesOf,
  getActiveSession,
  getTask,
  getTaskContext,
  openDb,
  readyTasks,
  removeDependencies,
  resolveDbPath,
  setTaskLifecycle,
  shQuote,
  startReadyTasks,
  startSession,
  submitHandoff,
  unmetDependencies,
} from "../src/core";
import type { ToolContext } from "../src/mcp";
import { loadRows } from "../src/sidebar/model";
import { git, tamJson, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

describe("task chains", () => {
  let db: Db;
  let g: number;
  const launched: { taskId: number; prompt: string }[] = [];
  const opts = {
    root: "/r",
    dbPath: ":memory:",
    launch: (taskId: number, prompt: string) => {
      launched.push({ taskId, prompt });
      return startSession(db, { taskId, cwd: "/r" }).id;
    },
  };
  beforeEach(() => {
    db = openDb(":memory:");
    g = createGoal(db, { title: "g" }).id;
    launched.length = 0;
  });
  afterEach(() => db.close());
  const task = (title: string, parentTaskId?: number) =>
    createTask(db, { goalId: g, title, parentTaskId }).id;

  it("refuses loops and self-waits", () => {
    const [a, b, c] = [task("a"), task("b"), task("c")];
    addDependency(db, b, a);
    addDependency(db, c, b);
    expect(() => addDependency(db, a, c)).toThrow(/would be a loop/);
    expect(() => addDependency(db, a, a)).toThrow(/can't wait for itself/);
    expect(unmetDependencies(db)).toEqual(
      new Map([
        [b, [a]],
        [c, [b]],
      ]),
    );
    expect(removeDependencies(db, c)).toBe(1);
  });

  it("starts a waiting task once every task it waits for finishes, exactly once", () => {
    const [a, b, c] = [task("Schema"), task("API"), task("Docs")];
    addDependency(db, c, a);
    addDependency(db, c, b);
    expect(readyTasks(db)).toEqual([]);
    setTaskLifecycle(db, a, "closed");
    expect(startReadyTasks(db, opts)).toEqual([]); // still waiting for b
    setTaskLifecycle(db, b, "closed");
    expect(readyTasks(db)).toEqual([c]);
    const started = startReadyTasks(db, opts);
    expect(started).toEqual([{ taskId: c, sessionId: expect.any(String) }]);
    expect(launched[0]?.prompt).toMatch(
      /^#1 "Schema", #2 "API" finished, so your tandem task "Docs"/,
    );
    expect(startReadyTasks(db, opts)).toEqual([]); // fired already
    expect(dependenciesOf(db, c).every((d) => d.done)).toBe(true);
  });

  it("counts a completed handoff as finished and puts it in the brief", () => {
    const p = task("parent");
    const a = task("Parser", p);
    const b = task("Printer", p);
    addDependency(db, b, a);
    submitHandoff(db, { childTaskId: a, outcome: "blocked", summary: "need a grammar" });
    expect(readyTasks(db)).toEqual([]);
    submitHandoff(db, {
      childTaskId: a,
      outcome: "completed",
      summary: "parser in src/parse.ts",
      git: { branch: "tandem/2-parser", commit: "abcdef1234" },
    });
    expect(readyTasks(db)).toEqual([b]);
    expect(getTaskContext(db, b).brief).toContain(
      '## Started after\n- #2 "Parser" — completed (tandem/2-parser @ abcdef1): parser in src/parse.ts',
    );
    const row = loadRows(db).find((r) => r.kind === "task" && r.task.id === b);
    expect(row).toMatchObject({ waitsFor: [] });
  });

  it("shows what a task waits for in the sidebar rows", () => {
    const [a, b] = [task("a"), task("b")];
    addDependency(db, b, a);
    expect(loadRows(db).find((r) => r.kind === "task" && r.task.id === b)).toMatchObject({
      waitsFor: [a],
    });
  });
});

describe("chained subtasks (delegate_task after)", () => {
  const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  let ctx: ToolContext;
  let socket: string;
  beforeEach(() => {
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    vi.stubEnv("TAM_TMUX_SOCKET", socket);
    vi.stubEnv(
      "TAM_AGENT_CMD",
      `FAKE_OUT=${shQuote(join(repo.root, "fake.json"))} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
    );
    const dbPath = resolveDbPath(repo.dir);
    db = openDb(dbPath);
    const parent = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Lang" });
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

  it("waits, then starts from the finished sibling's commit when it hands back", async () => {
    const parent = await memoryClient(ctx);
    const first = await call(parent, "delegate_task", { title: "Parser", instructions: "parse" });
    expect(first.isError).toBe(false);
    const second = await call(parent, "delegate_task", {
      title: "Printer",
      instructions: "print what the parser makes",
      after: [first.data.childTaskId],
    });
    expect(second.data).toMatchObject({ sessionId: null, worktreePath: null, waitsFor: [2] });
    expect(getActiveSession(db, 3)).toBeUndefined();
    expect(
      (await call(parent, "delegate_task", { title: "x", instructions: "y", after: [1] })).data
        .error.code,
    ).toBe("INVALID_INPUT");

    // the first child commits and hands back
    const wt = first.data.worktreePath as string;
    git(
      wt,
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "parser",
    );
    const head = git(wt, "rev-parse", "HEAD");
    const childSession = getActiveSession(db, 2);
    const child = await memoryClient({ ...ctx, taskId: 2, sessionId: childSession?.id ?? "" });
    const h = await call(child, "submit_handoff", { outcome: "completed", summary: "parser done" });
    expect(h.data.started).toEqual([{ taskId: 3, sessionId: expect.any(String) }]);

    const printer = getTask(db, 3);
    expect(printer.worktreePath).toEqual(expect.any(String));
    expect(printer.baseRef).toBe(head);
    expect(getActiveSession(db, 3)?.cwd).toBe(printer.worktreePath);
  });
});

describe("tandem new --after / tandem chain / tandem done", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("records the wait and reports it", () => {
    tamJson(repo.dir, ["goal", "new", "g"]);
    tamJson(repo.dir, ["new", "Schema"]);
    const t = tamJson(repo.dir, ["new", "API", "--after", "1"]);
    expect(t.data).toMatchObject({ id: 2, after: [1], started: [] });
    expect(tamJson(repo.dir, ["chain", "1", "--after", "2"]).data.error.code).toBe("CONFLICT");
    const c = tamJson(repo.dir, ["chain", "2", "--clear"]);
    expect(c.data.after).toEqual([]);
  });
});
