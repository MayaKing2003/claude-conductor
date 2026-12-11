import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activeRun,
  createGoal,
  createTask,
  type Db,
  delegateTask,
  finishStep,
  flowKickoff,
  getRun,
  getTaskHistory,
  historyEntries,
  listHandoffs,
  listSteps,
  openDb,
  queueFlow,
  resolveFlow,
  runLine,
  type Session,
  setTaskAgent,
  shQuote,
  startSession,
  stepInput,
  undoKickoff,
} from "../src/core";
import { handleHook } from "../src/hooks";
import { runTam, tamJson, tempRepo } from "./helpers";
import { call, memoryClient } from "./mcp-helpers";

describe("flows", () => {
  let db: Db;
  let taskId: number;
  let goalId: number;
  let cwd: string;
  let s: Session;
  beforeEach(() => {
    db = openDb(":memory:");
    goalId = createGoal(db, { title: "g" }).id;
    taskId = createTask(db, { goalId, title: "Login" }).id;
    cwd = mkdtempSync(join(tmpdir(), "tandem-flow-"));
    s = startSession(db, { taskId, cwd });
  });
  afterEach(() => {
    db.close();
    rmSync(cwd, { recursive: true, force: true });
  });

  /** Queue a run and deliver its first step to the agent, as a launch would. */
  const begin = (skills: string[], input = "add login") => {
    const run = queueFlow(db, taskId, { skills, input });
    const line = flowKickoff(db, { ...run, id: taskId, agent: "claude" } as never, "fallback");
    handleHook(db, s.id, "UserPromptSubmit", { prompt: line });
    return run;
  };
  const finish = (outcome: "done" | "blocked" = "done", output?: string) =>
    finishStep(db, { taskId, sessionId: s.id, summary: "ok", outcome, output });
  const stop = () => handleHook(db, s.id, "Stop", {});

  it("builds each step's input from the request and earlier outputs", () => {
    expect(stepInput({ input: "add login" }, [])).toBe("mode=auto add login");
    expect(stepInput({ input: "" }, ["plans/1.md", "r.md"])).toBe(
      "mode=auto (earlier steps wrote: plans/1.md, r.md)",
    );
  });

  it("continues with the next skill once a step is done, passing its output on", () => {
    const run = begin(["plan", "write", "test"]);
    expect(listSteps(db, taskId)[0]).toMatchObject({
      skill: "plan",
      status: "running",
      runId: run.id,
    });
    writeFileSync(join(cwd, "plan.md"), "x");
    finish("done", "plan.md");
    const out = stop();
    expect(out?.decision).toBe("block");
    expect(out?.reason).toContain('step 2 of 3: use the Tandem skill "write"');
    expect(out?.reason).toContain("use: mode=auto add login (earlier steps wrote: plan.md)");
    expect(listSteps(db, taskId).at(-1)).toMatchObject({
      skill: "write",
      status: "running",
      mode: "auto",
    });
    expect(runLine(db, getRun(db, run.id))).toBe("plan ✓ write ● test ·");
    finish();
    expect(stop()?.reason).toContain('"test"');
    finish();
    expect(stop()).toBeUndefined(); // the last step: the agent may stop
    expect(getRun(db, run.id).status).toBe("done");
    expect(runLine(db, getRun(db, run.id))).toBe("plan ✓ write ✓ test ✓");
  });

  it("reminds once when a step stops without reporting, then pauses", () => {
    const run = begin(["plan", "write"]);
    expect(stop()?.reason).toContain("hasn't reported back");
    expect(stop()).toBeUndefined();
    expect(getRun(db, run.id)).toMatchObject({ status: "paused" });
    expect(getRun(db, run.id).reason).toContain("without reporting");
  });

  it("stops the chain on a blocked step or a missing output", () => {
    const run = begin(["plan", "write"]);
    finish("blocked");
    expect(stop()).toBeUndefined();
    expect(getRun(db, run.id).status).toBe("blocked");
    expect(runLine(db, getRun(db, run.id))).toBe("plan ✗ write ·");

    db.prepare("UPDATE flow_runs SET status = 'stopped'").run();
    const run2 = begin(["plan", "write"]);
    finish("done", "plans/nowhere.md");
    expect(stop()).toBeUndefined();
    expect(getRun(db, run2.id)).toMatchObject({ status: "blocked" });
    expect(getRun(db, run2.id).reason).toContain("doesn't exist");
  });

  it("pauses when the user types a message or runs a skill by hand", () => {
    const run = begin(["plan", "write"]);
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "wait, use OAuth" });
    expect(getRun(db, run.id)).toMatchObject({ status: "paused", reason: "you typed a message" });

    db.prepare("UPDATE flow_runs SET status = 'stopped'").run();
    const run2 = begin(["plan", "write"]);
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "/tandem:test the redirect" });
    expect(getRun(db, run2.id)).toMatchObject({
      status: "paused",
      reason: "you ran test by hand",
    });
    finish(); // the hand-run step finishing doesn't restart the flow
    expect(stop()).toBeUndefined();
  });

  it("finish_step closes the step in flight whatever skill name the agent gives", () => {
    const run = begin(["plan", "write"]);
    finishStep(db, {
      taskId,
      sessionId: s.id,
      summary: "ok",
      outcome: "done",
      skill: "tandem:plan",
    });
    expect(stop()?.reason).toContain('"write"');
    expect(listSteps(db, taskId).map((x) => [x.skill, x.status])).toEqual([
      ["plan", "done"],
      ["write", "running"],
    ]);
    expect(getRun(db, run.id).status).toBe("running");
  });

  it("a URL output (a PR, a release) isn't checked as a file", () => {
    const run = begin(["deploy", "plan"]);
    finish("done", "https://github.com/o/r/pull/7");
    expect(stop()?.reason).toContain('"plan"');
    expect(getRun(db, run.id).status).toBe("running");
  });

  it("Tandem's own typed messages (wake-ups) don't pause a flow", () => {
    const run = begin(["plan", "write"]);
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "[tandem] It's your turn to change x.ts" });
    expect(getRun(db, run.id).status).toBe("running");
  });

  it("a launch that fails after the kickoff queues the flow again", () => {
    const run = queueFlow(db, taskId, { skills: ["plan", "write"] });
    flowKickoff(db, { ...run, id: taskId, agent: "claude" } as never, "fallback");
    expect(getRun(db, run.id).status).toBe("running");
    undoKickoff(db, taskId);
    expect(getRun(db, run.id)).toMatchObject({ status: "queued", position: 0 });
    expect(listSteps(db, taskId)[0]?.status).toBe("abandoned");
    // the next start sends the first step again
    expect(flowKickoff(db, { ...run, id: taskId, agent: "claude" } as never, "x")).toMatch(/plan/);
  });

  it("an empty --skills is an error, not the default flow", () => {
    expect(() => resolveFlow(undefined, [])).toThrow(/--skills is empty/);
  });

  it("allows one flow per task", () => {
    begin(["plan"]);
    expect(() => queueFlow(db, taskId, { skills: ["write"] })).toThrow(/already has a flow/);
  });

  it("asks a subtask to hand off when its flow ends", () => {
    const child = createTask(db, { goalId, title: "child", parentTaskId: taskId });
    const cs = startSession(db, { taskId: child.id, cwd });
    queueFlow(db, child.id, { skills: ["write"] });
    const line = flowKickoff(db, child, "fallback");
    handleHook(db, cs.id, "UserPromptSubmit", { prompt: line });
    finishStep(db, { taskId: child.id, sessionId: cs.id, summary: "ok", outcome: "done" });
    expect(handleHook(db, cs.id, "Stop", {})?.reason).toContain("call submit_handoff");
  });

  it("agents without a Stop hook get the next step from finish_step", async () => {
    setTaskAgent(db, taskId, "codex");
    const run = queueFlow(db, taskId, { skills: ["plan", "test"] });
    const line = flowKickoff(db, { ...run, id: taskId, agent: "codex" } as never, "fallback");
    expect(line).toMatch(/^Use the Tandem skill "plan"/);
    const client = await memoryClient({ db, dbPath: ":memory:", taskId, sessionId: s.id });
    const r = await call(client, "finish_step", { summary: "planned", outcome: "done" });
    expect(r.data.next).toContain('use the Tandem skill "test"');
    const r2 = await call(client, "finish_step", { summary: "tested", outcome: "done" });
    expect(r2.data.next).toBe("The flow is finished.");
    expect(activeRun(db, taskId)).toBeUndefined();
  });

  it("/tandem:flow starts the cycle in the same session (start_flow), then the Stop hook runs it", async () => {
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "/tandem:flow add a login page" });
    expect(listSteps(db, taskId)[0]).toMatchObject({ skill: "flow", status: "running" });
    const client = await memoryClient({ db, dbPath: ":memory:", taskId, sessionId: s.id });
    const r = await call(client, "start_flow", { input: "add a login page" });
    expect(r.data.skills).toEqual(["plan", "write", "test", "deploy"]);
    expect(r.data.next).toContain('step 1 of 4: use the Tandem skill "plan"');
    expect(listSteps(db, taskId).map((x) => [x.skill, x.status])).toEqual([
      ["flow", "done"],
      ["plan", "running"],
    ]);
    finish();
    expect(stop()?.reason).toContain('step 2 of 4: use the Tandem skill "write"');
    expect(activeRun(db, taskId)?.status).toBe("running");
  });

  it("a flow can't contain the flow skill", () => {
    expect(() => resolveFlow(undefined, ["plan", "flow"])).toThrow(/can't contain the flow skill/);
  });

  it("history shows the run", () => {
    begin(["plan"]);
    finish();
    stop();
    const texts = historyEntries(getTaskHistory(db, taskId)).map((e) => e.text);
    expect(texts).toContain("flow plan started (plan)");
    expect(texts.some((t) => t.startsWith("flow plan done"))).toBe(true);
  });
});

// ---- end to end ----

const SCRIPTED = join(import.meta.dirname, "fixtures", "scripted-agent.mjs");

async function waitFor<T>(fn: () => T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 150));
  }
}

describe("tandem flow (end to end)", () => {
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  let saved: NodeJS.ProcessEnv;
  let outcomeFile: string;
  const status = (task = 1) =>
    tamJson(repo.dir, ["flow", "status", String(task)]).data as {
      run: { status: string } | null;
      steps: { skill: string; status: string; input: string }[];
    };

  beforeEach(() => {
    saved = { ...process.env };
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    outcomeFile = join(repo.root, "outcome");
    process.env.TAM_TMUX_SOCKET = socket;
    process.env.TAM_AGENT_CMD = `FAKE_WRITE_OUTPUTS=1 FAKE_OUTCOME_FILE=${shQuote(outcomeFile)} ${shQuote(process.execPath)} ${shQuote(SCRIPTED)}`;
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

  it("runs every skill in order, each getting the earlier outputs", async () => {
    const r = runTam(repo.dir, ["flow", "1", "--skills", "plan,write,test", "-i", "add login"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("Started flow plan-write-test on #1");
    await waitFor(() => status().run?.status === "done");
    const steps = status().steps;
    expect(steps.map((s) => [s.skill, s.status])).toEqual([
      ["plan", "done"],
      ["write", "done"],
      ["test", "done"],
    ]);
    expect(steps[2]?.input).toBe(
      "mode=auto add login (earlier steps wrote: out-plan.md, out-write.md)",
    );
  }, 90_000);

  it("a blocked step stops the chain; resume reruns it and goes on", async () => {
    writeFileSync(outcomeFile, "blocked");
    runTam(repo.dir, ["flow", "1", "--skills", "plan,write"]);
    await waitFor(() => status().run?.status === "blocked");
    expect(runTam(repo.dir, ["flow", "1"]).stderr).toContain("already has a flow");
    writeFileSync(outcomeFile, "done");
    await waitFor(() => {
      const db = openDb(join(repo.dir, ".git", "tam", "tam.db"));
      try {
        return db.prepare("SELECT 1 FROM sessions WHERE status = 'idle'").get() !== undefined;
      } finally {
        db.close();
      }
    });
    const r = runTam(repo.dir, ["flow", "resume", "1"]);
    expect(r.stderr).toBe("");
    await waitFor(() => status().run?.status === "done");
    expect(status().steps.map((s) => [s.skill, s.status])).toEqual([
      ["plan", "blocked"],
      ["plan", "done"],
      ["write", "done"],
    ]);
  }, 90_000);

  it("a subtask delegated with a flow runs it and hands back", async () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    const db = openDb(dbPath);
    try {
      const d = delegateTask(db, {
        parentTaskId: 1,
        title: "Callback route",
        instructions: "add /callback",
        parentCwd: repo.dir,
        dbPath,
        flow: "default",
      });
      await waitFor(() => listHandoffs(db, 1, { unreadOnly: false }).length > 0, 60_000);
      expect(activeRun(db, d.childTaskId)).toBeUndefined();
      expect(listSteps(db, d.childTaskId).map((s) => s.skill)).toEqual([
        "plan",
        "write",
        "test",
        "deploy",
      ]);
    } finally {
      db.close();
    }
  }, 90_000);
});
