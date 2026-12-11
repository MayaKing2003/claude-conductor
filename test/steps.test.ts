import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { titleFrom } from "../src/cli/steps";
import {
  createGoal,
  createTask,
  type Db,
  finishStep,
  getTaskHistory,
  historyEntries,
  listSteps,
  noteStepPrompt,
  openDb,
  parseStepPrompt,
  recordSessionStatus,
  recordStep,
  removeSkill,
  restoreSkill,
  sendStep,
  shQuote,
  startSession,
} from "../src/core";
import { handleHook } from "../src/hooks";
import { readJsonLines, runTam, tamJson, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

describe("titleFrom", () => {
  it("takes the first sentence, at most 80 characters", () => {
    expect(titleFrom("Add OAuth login. Keep password login.")).toBe("Add OAuth login");
    expect(titleFrom("x".repeat(100))).toHaveLength(78);
  });
});

describe("steps", () => {
  let db: Db;
  let taskId: number;
  beforeEach(() => {
    db = openDb(":memory:");
    taskId = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "t" }).id;
  });
  afterEach(() => db.close());

  it("parses Claude and plain step lines", () => {
    expect(parseStepPrompt("/tandem:plan add a login page")).toEqual({
      skill: "plan",
      input: "add a login page",
    });
    expect(parseStepPrompt("/tandem:test")).toEqual({ skill: "test", input: "" });
    expect(
      parseStepPrompt('Use the Tandem skill "debug": read /x/SKILL.md and follow it. Input: crash'),
    ).toEqual({ skill: "debug", input: "crash" });
    expect(parseStepPrompt("please plan this")).toBeUndefined();
    expect(parseStepPrompt("/plan x")).toBeUndefined();
  });

  it("confirms a sent step when its prompt arrives, then finishes it", () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    const sent = recordStep(db, { taskId, sessionId: s.id, skill: "plan", status: "sent" });
    expect(noteStepPrompt(db, taskId, s.id, "/tandem:plan x")?.id).toBe(sent.id);
    expect(listSteps(db, taskId)[0]?.status).toBe("running");
    const done = finishStep(db, {
      taskId,
      sessionId: s.id,
      summary: "wrote the plan",
      outcome: "done",
      output: "plans/1-x.md",
    });
    expect(done).toMatchObject({ id: sent.id, status: "done", output: "plans/1-x.md" });
    expect(done.finishedAt).toBeTruthy();
  });

  it("records steps the user types, and abandons one still running", () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    noteStepPrompt(db, taskId, s.id, "/tandem:write");
    noteStepPrompt(db, taskId, s.id, "/tandem:debug the crash");
    expect(listSteps(db, taskId).map((x) => [x.skill, x.status, x.input])).toEqual([
      ["write", "abandoned", ""],
      ["debug", "running", "the crash"],
    ]);
    expect(noteStepPrompt(db, taskId, s.id, "fix it")).toBeUndefined();
  });

  it("finish_step without a recorded step records one", () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    const st = finishStep(db, {
      taskId,
      sessionId: s.id,
      summary: "stuck",
      outcome: "blocked",
      skill: "test",
    });
    expect(st).toMatchObject({ skill: "test", status: "blocked", summary: "stuck" });
  });

  it("refuses to type while the agent is busy or waiting", () => {
    const s = startSession(db, { taskId, cwd: "/r", tmuxPane: "%999" });
    recordSessionStatus(db, s.id, "working");
    expect(() => sendStep(db, taskId, "plan", "")).toThrow(/busy/);
    recordSessionStatus(db, s.id, "waiting");
    expect(() => sendStep(db, taskId, "plan", "")).toThrow(/waiting for you/);
    expect(listSteps(db, taskId)).toEqual([]);
  });

  it("refuses unknown and turned-off skills", () => {
    const s = startSession(db, { taskId, cwd: "/r", tmuxPane: "%999" });
    recordSessionStatus(db, s.id, "idle");
    expect(() => sendStep(db, taskId, "nope", "")).toThrow(/no skill named nope/);
    removeSkill("deploy");
    try {
      expect(() => sendStep(db, taskId, "deploy", "")).toThrow(/turned off/);
    } finally {
      restoreSkill("deploy");
    }
  });

  it("the UserPromptSubmit hook records a typed /tandem: step", () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "/tandem:plan a login page" });
    expect(listSteps(db, taskId)[0]).toMatchObject({
      skill: "plan",
      input: "a login page",
      status: "running",
      sessionId: s.id,
    });
  });

  it("finish_step is an MCP tool, and steps show in history", async () => {
    const s = startSession(db, { taskId, cwd: "/r" });
    noteStepPrompt(db, taskId, s.id, "/tandem:plan");
    const client = await memoryClient({ db, dbPath: ":memory:", taskId, sessionId: s.id });
    const r = await call(client, "finish_step", {
      summary: "plan written",
      outcome: "done",
      output: "plans/2-x.md",
    });
    expect(r).toMatchObject({ isError: false, data: { skill: "plan", status: "done" } });
    const texts = historyEntries(getTaskHistory(db, taskId)).map((e) => e.text);
    expect(texts).toContain("step plan done: plan written → plans/2-x.md");
  });
});

// ---- end to end: real tmux (private socket), the real CLI, a scripted agent ----

const SCRIPTED = join(import.meta.dirname, "fixtures", "scripted-agent.mjs");

async function waitFor<T>(fn: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("tandem step (end to end)", () => {
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  let log: string;
  let saved: NodeJS.ProcessEnv;
  const dbFile = () => join(repo.dir, ".git", "tam", "tam.db");
  const steps = () => tamJson(repo.dir, ["steps", "1"]).data as { skill: string; status: string }[];
  const prompts = () =>
    readJsonLines<{ prompt?: string }>(log).flatMap((e) => (e.prompt ? [e.prompt] : []));
  const agent = (extra = "") => {
    process.env.TAM_AGENT_CMD = `FAKE_LOG=${shQuote(log)} ${extra} ${shQuote(process.execPath)} ${shQuote(SCRIPTED)}`;
  };

  beforeEach(() => {
    saved = { ...process.env };
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    log = join(repo.root, "prompts.jsonl");
    process.env.TAM_TMUX_SOCKET = socket;
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "Login page"]);
  });
  afterEach(() => {
    process.env = saved;
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    repo.cleanup();
  });

  const idle = () => {
    const db = openDb(dbFile());
    try {
      return db.prepare("SELECT status FROM sessions WHERE status = 'idle'").get() !== undefined;
    } finally {
      db.close();
    }
  };

  it("types a step into an idle agent, which runs and finishes it", async () => {
    agent();
    expect(runTam(repo.dir, ["open", "1", "--background"]).code).toBe(0);
    await waitFor(idle);
    const r = runTam(repo.dir, ["step", "1", "plan", "add", "a", "login", "page"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("Typed into #1's agent: /tandem:plan add a login page");
    expect(r.stdout).not.toContain("hasn't confirmed");
    await waitFor(() => steps()[0]?.status === "done");
    expect(prompts()).toEqual(["/tandem:plan add a login page"]);
    expect(runTam(repo.dir, ["steps", "1"]).stdout).toContain("fake ran plan on add a login page");
  }, 60_000);

  it("presses Enter again when the agent drops the first one", async () => {
    agent("FAKE_DROP_FIRST_ENTER=1");
    runTam(repo.dir, ["open", "1", "--background"]);
    await waitFor(idle);
    const r = runTam(repo.dir, ["--json", "step", "1", "write"]);
    expect(JSON.parse(r.stdout)).toMatchObject({ confirmed: true, launched: false });
    await waitFor(() => steps()[0]?.status === "done");
    expect(prompts()).toEqual(["/tandem:write"]);
  }, 60_000);

  it("tandem plan creates a task and starts its agent on the plan skill", async () => {
    agent();
    const r = runTam(repo.dir, ["plan", "Add OAuth login. Keep password login working."]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("Created #2 and started its agent");
    expect(tamJson(repo.dir, ["show", "2"]).data).toMatchObject({
      title: "Add OAuth login",
      instructions: "Add OAuth login. Keep password login working.",
    });
    await waitFor(() => existsSync(log) && prompts().length > 0);
    expect(prompts()).toEqual(["/tandem:plan Add OAuth login. Keep password login working."]);
  }, 60_000);

  it("starts the agent with the step as its first prompt when none is running", async () => {
    agent();
    const r = runTam(repo.dir, ["--json", "step", "1", "test"]);
    expect(JSON.parse(r.stdout)).toMatchObject({ confirmed: true, launched: true });
    await waitFor(() => steps()[0]?.status === "done");
    expect(prompts()).toEqual(["/tandem:test"]);
  }, 60_000);
});
