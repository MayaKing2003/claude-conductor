import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activeRun,
  configDir,
  contextUse,
  createGoal,
  createTask,
  type Db,
  endSession,
  findResumableConversation,
  finishStep,
  flowKickoff,
  getRun,
  getSession,
  getTask,
  getTaskContext,
  listAllCheckpoints,
  noteContext,
  openDb,
  queueFlow,
  ROLLOVER_REQUEST,
  rolloverOnStop,
  rollSession,
  type Session,
  saveCheckpoint,
  setTranscriptPath,
  shQuote,
  startSession,
  submitHandoff,
  toggleSetting,
  typeLine,
} from "../src/core";
import { briefProvider, driftProvider, handleHook } from "../src/hooks";
import { readJsonLines, runTam, tempRepo } from "./helpers";

beforeEach(() => {
  rmSync(configDir(), { recursive: true, force: true });
  mkdirSync(configDir(), { recursive: true });
});
afterEach(() => rmSync(configDir(), { recursive: true, force: true }));

const state = (db: Db, id: string) =>
  (db.prepare("SELECT rollover FROM sessions WHERE id = ?").get(id) as { rollover: string | null })
    .rollover;

describe("rollover", () => {
  let db: Db;
  let taskId: number;
  let session: Session;
  beforeEach(() => {
    db = openDb(":memory:");
    taskId = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Parser" }).id;
    session = startSession(db, { taskId, cwd: "/nowhere" });
  });
  afterEach(() => db.close());

  it("reads context use from the status line, computing it when Claude doesn't", () => {
    expect(contextUse({ context_window: { used_percentage: 42, total_input_tokens: 9 } })).toEqual({
      pct: 42,
      tokens: 9,
      size: null,
    });
    expect(
      contextUse({ context_window: { total_input_tokens: 50_000, context_window_size: 200_000 } })
        .pct,
    ).toBe(25);
    expect(contextUse({ context_window: { used_percentage: null } }).pct).toBeNull();
    expect(contextUse(null)).toEqual({ pct: null, tokens: null, size: null });
  });

  it("marks a session due once, at the threshold, for Claude only, unless turned off", () => {
    expect(noteContext(db, session.id, { pct: 60, tokens: 1, size: 2 })).toBe(false);
    expect(state(db, session.id)).toBeNull();
    expect(noteContext(db, session.id, { pct: 75, tokens: 1, size: 2 })).toBe(true);
    expect(noteContext(db, session.id, { pct: 90, tokens: 1, size: 2 })).toBe(false); // already due
    expect(state(db, session.id)).toBe("due");

    const other = createTask(db, { goalId: 1, title: "Other" }).id;
    db.prepare("UPDATE tasks SET agent = 'codex' WHERE id = ?").run(other);
    const codex = startSession(db, { taskId: other, cwd: "/nowhere", agent: "codex" });
    expect(noteContext(db, codex.id, { pct: 99, tokens: 1, size: 2 })).toBe(false);

    toggleSetting("rollover"); // off
    const third = createTask(db, { goalId: 1, title: "Third" }).id;
    const s3 = startSession(db, { taskId: third, cwd: "/nowhere" });
    expect(noteContext(db, s3.id, { pct: 99, tokens: 1, size: 2 })).toBe(false);
  });

  it("asks for the summary at the end of a turn, then rolls over at the next", () => {
    const started: string[] = [];
    const start = (s: Session) => started.push(s.id);
    expect(rolloverOnStop(db, session, start)).toBeUndefined(); // not due
    noteContext(db, session.id, { pct: 80, tokens: 1, size: 2 });
    expect(rolloverOnStop(db, session, start)).toBe(ROLLOVER_REQUEST);
    expect(state(db, session.id)).toBe("asked");
    saveCheckpoint(db, { taskId, sessionId: session.id, current: "halfway" });
    expect(rolloverOnStop(db, session, start)).toBe("rolling");
    expect(started).toEqual([session.id]);
    expect(rolloverOnStop(db, session, start)).toBeUndefined(); // only once
  });

  it("rolls over even if the agent never saved the summary", () => {
    const start = () => {};
    noteContext(db, session.id, { pct: 80, tokens: 1, size: 2 });
    rolloverOnStop(db, session, start);
    expect(rolloverOnStop(db, session, start)).toBe("rolling");
  });

  it("waits before asking again after a failed rollover; frees a stuck one", () => {
    db.prepare(
      `UPDATE sessions SET rollover = NULL, rollover_at = ${"strftime('%Y-%m-%dT%H:%M:%fZ','now')"} WHERE id = ?`,
    ).run(session.id);
    expect(noteContext(db, session.id, { pct: 90, tokens: 1, size: 2 })).toBe(false);
    db.prepare("UPDATE sessions SET rollover_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(
      session.id,
    );
    expect(noteContext(db, session.id, { pct: 90, tokens: 1, size: 2 })).toBe(true);

    db.prepare(
      "UPDATE sessions SET rollover = 'rolling', rollover_at = '2020-01-01T00:00:00.000Z' WHERE id = ?",
    ).run(session.id);
    expect(rolloverOnStop(db, session, () => {})).toBeUndefined();
    expect(state(db, session.id)).toBeNull();
  });

  it("holds back what the flow says next for the fresh session, applying its gates now", () => {
    const child = createTask(db, { goalId: 1, title: "child", parentTaskId: taskId });
    const cs = startSession(db, { taskId: child.id, cwd: "/nowhere" });
    queueFlow(db, child.id, { skills: ["write"] });
    handleHook(db, cs.id, "UserPromptSubmit", { prompt: flowKickoff(db, child, "x") });
    finishStep(db, { taskId: child.id, sessionId: cs.id, summary: "ok", outcome: "done" });
    noteContext(db, cs.id, { pct: 80, tokens: 1, size: 2 });
    expect(handleHook(db, cs.id, "Stop", {})?.reason).toBe(ROLLOVER_REQUEST);
    expect(activeRun(db, child.id)).toBeUndefined(); // the flow finished (and pinged)
    const held = db.prepare("SELECT rollover_next FROM sessions WHERE id = ?").get(cs.id) as {
      rollover_next: string | null;
    };
    expect(held.rollover_next).toContain("submit_handoff");

    // a blocked step halts the flow at once; nothing is held back
    const t2 = createTask(db, { goalId: 1, title: "t2" }).id;
    const s2 = startSession(db, { taskId: t2, cwd: "/nowhere" });
    const run = queueFlow(db, t2, { skills: ["plan", "write"] });
    handleHook(db, s2.id, "UserPromptSubmit", { prompt: flowKickoff(db, getTask(db, t2), "x") });
    finishStep(db, { taskId: t2, sessionId: s2.id, summary: "no", outcome: "blocked" });
    noteContext(db, s2.id, { pct: 80, tokens: 1, size: 2 });
    handleHook(db, s2.id, "Stop", {});
    expect(getRun(db, run.id).status).toBe("blocked");
  });

  it("a rollover that can't start a new session gives the flow step back to the old one", () => {
    const t = createTask(db, { goalId: 1, title: "t" }).id;
    const repo = tempRepo();
    const s = startSession(db, { taskId: t, cwd: repo.dir }); // a real repo: the start itself fails
    queueFlow(db, t, { skills: ["plan", "write"] });
    handleHook(db, s.id, "UserPromptSubmit", { prompt: flowKickoff(db, getTask(db, t), "x") });
    finishStep(db, { taskId: t, sessionId: s.id, summary: "ok", outcome: "done" });
    noteContext(db, s.id, { pct: 80, tokens: 1, size: 2 });
    handleHook(db, s.id, "Stop", {}); // due: write is next, held back
    rolloverOnStop(db, getSession(db, s.id), () => {}); // rolling
    db.prepare("UPDATE tasks SET lifecycle = 'closed' WHERE id = ?").run(t); // the start fails
    db.prepare("UPDATE sessions SET status = 'idle' WHERE id = ?").run(s.id); // its turn ended
    expect(() => rollSession(db, s.id, { dbPath: ":memory:", idleWaitMs: 0 })).toThrow();
    const write = db
      .prepare("SELECT status, session_id FROM steps WHERE task_id = ? AND skill = 'write'")
      .get(t);
    expect(write).toEqual({ status: "running", session_id: s.id });
    expect(getSession(db, s.id).status).toBe("idle");
    repo.cleanup();
  });

  it("never cuts a busy agent's turn short, and skips a session that already ended", () => {
    noteContext(db, session.id, { pct: 80, tokens: 1, size: 2 });
    rolloverOnStop(db, session, () => {});
    rolloverOnStop(db, session, () => {}); // rolling
    db.prepare("UPDATE sessions SET status = 'working' WHERE id = ?").run(session.id);
    const r = rollSession(db, session.id, { dbPath: ":memory:", idleWaitMs: 0 });
    expect(r.to).toBeUndefined();
    expect(r.skipped).toMatch(/busy/);
    expect(state(db, session.id)).toBe("asked");
    expect(rolloverOnStop(db, session, () => {})).toBe("rolling"); // at the end of that turn

    endSession(db, session.id, "session end");
    const r2 = rollSession(db, session.id, { dbPath: ":memory:", idleWaitMs: 0 });
    expect(r2.skipped).toMatch(/already ended/);
    expect(state(db, session.id)).toBe("done");
  });

  it("the Stop hook sends the request; PreCompact gets the same summary rules", () => {
    noteContext(db, session.id, { pct: 80, tokens: 1, size: 2 });
    expect(handleHook(db, session.id, "Stop", {})).toEqual({
      decision: "block",
      reason: ROLLOVER_REQUEST,
    });
    expect(handleHook(db, session.id, "PreCompact", { trigger: "auto" })?.text).toMatch(
      /can't see this conversation/,
    );
  });

  it("never resumes a conversation that rolled over", () => {
    const dir = join(configDir(), "t");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "a.jsonl");
    writeFileSync(file, "");
    setTranscriptPath(db, session.id, file);
    expect(findResumableConversation(db, taskId)).toBe(session.claudeSessionId);
    // due (or asked, or a stuck rolling) never rolled: still the conversation to resume
    noteContext(db, session.id, { pct: 80, tokens: 1, size: 2 });
    expect(findResumableConversation(db, taskId)).toBe(session.claudeSessionId);
    db.prepare("UPDATE sessions SET rollover = 'done' WHERE id = ?").run(session.id);
    expect(findResumableConversation(db, taskId)).toBeUndefined();
  });

  it("never falls back past a finished rollover to an older conversation", () => {
    const dir = join(configDir(), "t2");
    mkdirSync(dir, { recursive: true });
    const older = join(dir, "older.jsonl");
    writeFileSync(older, "");
    setTranscriptPath(db, session.id, older);
    db.prepare(
      "UPDATE sessions SET rollover = 'done', started_at = '2026-01-01T00:00:00.000Z' WHERE id = ?",
    ).run(session.id);
    endSession(db, session.id, "rolled over");
    // the fresh session hasn't written a transcript yet
    const fresh = startSession(db, { taskId, cwd: "/tmp" });
    expect(findResumableConversation(db, taskId)).toBeUndefined();
    const file = join(dir, "fresh.jsonl");
    writeFileSync(file, "");
    setTranscriptPath(db, fresh.id, file);
    expect(findResumableConversation(db, taskId)).toBe(fresh.claudeSessionId);
  });
});

describe("the summary and history mode", () => {
  let db: Db;
  let taskId: number;
  beforeEach(() => {
    db = openDb(":memory:");
    taskId = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Parser" }).id;
  });
  afterEach(() => db.close());

  it("the brief shows the summary fields and flags unresolved requests", () => {
    saveCheckpoint(db, {
      taskId,
      requests: ['"use tabs"', 'UNRESOLVED: "2 spaces" vs "tabs"'],
      current: "rewriting parse()",
      tried: ["regex parser: too slow on 1 MB input"],
      files: ["src/parse.ts: the rewrite"],
      nextSteps: ["error cases"],
    });
    const brief = getTaskContext(db, taskId).brief;
    expect(brief).toMatch(/requests \(latest last\):\n- "use tabs"/);
    expect(brief).toMatch(/Ask the person about each UNRESOLVED request/);
    expect(brief).toMatch(/In progress: rewriting parse\(\)/);
    expect(brief).toMatch(/Tried and failed:\n- regex parser/);
    expect(brief).toMatch(/Files:\n- src\/parse.ts/);
    expect(brief).not.toContain("No checkpoint yet");
  });

  it("with history on, every checkpoint is kept", () => {
    saveCheckpoint(db, { taskId, completed: ["a"] });
    saveCheckpoint(db, { taskId, completed: ["b"] });
    expect(listAllCheckpoints(db, taskId)).toHaveLength(2);
  });

  it("with history off, only the latest summary stays, and handoffs keep working", () => {
    const child = createTask(db, { goalId: 1, title: "Child", parentTaskId: taskId }).id;
    const first = saveCheckpoint(db, { taskId: child, completed: ["a"] });
    submitHandoff(db, {
      childTaskId: child,
      outcome: "completed",
      summary: "s",
      checkpointId: first.id,
    });
    toggleSetting("history");
    saveCheckpoint(db, { taskId: child, completed: ["b"] });
    expect(listAllCheckpoints(db, child).map((c) => c.completed)).toEqual([["b"]]);
    const h = db.prepare("SELECT checkpoint_id FROM handoffs").get() as { checkpoint_id: null };
    expect(h.checkpoint_id).toBeNull();
  });

  it("with history off, agents aren't told to checkpoint or reminded", () => {
    const s = startSession(db, { taskId, cwd: "/nowhere" });
    expect(briefProvider(db, s, "SessionStart", {})).toMatch(/after meaningful progress/);
    toggleSetting("history");
    expect(briefProvider(db, s, "SessionStart", {})).toMatch(/Tandem asks for a checkpoint/);
    expect(driftProvider(db, s, "UserPromptSubmit", {})).toBeUndefined();
  });
});

// ---- end to end: real tmux (private socket), the real CLI, a scripted agent ----

const SCRIPTED = join(import.meta.dirname, "fixtures", "scripted-agent.mjs");

async function waitFor<T>(fn: () => T | undefined | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("rollover (end to end)", () => {
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  let log: string;
  let pctFile: string;
  let saved: NodeJS.ProcessEnv;
  let db: Db;
  beforeEach(() => {
    saved = { ...process.env };
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    log = join(repo.root, "agent.jsonl");
    pctFile = join(repo.root, "pct");
    writeFileSync(pctFile, "10");
    Object.assign(process.env, {
      TAM_TMUX_SOCKET: socket,
      TAM_AGENT_CMD: `FAKE_LOG=${shQuote(log)} FAKE_CONTEXT_FILE=${shQuote(pctFile)} ${shQuote(process.execPath)} ${shQuote(SCRIPTED)}`,
    });
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "Parser"]);
    db = openDb(join(repo.dir, ".git", "tam", "tam.db"));
  });
  afterEach(() => {
    db.close();
    process.env = saved;
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    repo.cleanup();
  });

  const sessions = () =>
    db
      .prepare("SELECT id, status, exit_reason, rollover, tmux_pane FROM sessions ORDER BY rowid")
      .all() as {
      id: string;
      status: string;
      exit_reason: string | null;
      rollover: string | null;
      tmux_pane: string;
    }[];
  const events = () =>
    readJsonLines<{ brief?: string | null; statusLine?: string; prompt?: string }>(log);
  const dump = () =>
    console.log(JSON.stringify({ sessions: sessions(), events: events() }, null, 1));

  it("a session near its limit writes the summary and a fresh one continues from it", async () => {
    try {
      runTam(repo.dir, ["open", "1", "--background"]);
      const first = await waitFor(() => sessions().find((s) => s.status === "idle"));
      writeFileSync(pctFile, "80");
      typeLine(first.tmux_pane, "keep going");
      const second = await waitFor(() =>
        sessions().find((s) => s.id !== first.id && s.status === "idle"),
      );
      // the new agent logs its brief just after its start hook marks it idle
      await waitFor(() => events().filter((e) => e.brief).length === 2);
      const old = sessions().find((s) => s.id === first.id);
      expect(old).toMatchObject({
        status: "stopped",
        exit_reason: "rolled over",
        rollover: "done",
      });
      expect(events().some((e) => e.statusLine === "tandem #1 · 80% context")).toBe(true);
      const briefs = events().flatMap((e) => (e.brief ? [e.brief] : []));
      expect(briefs).toHaveLength(2);
      expect(briefs[1]).toMatch(/"keep the API stable" \(replaces earlier: "rename freely"\)/);
      expect(briefs[1]).toMatch(/In progress: halfway through the parser rewrite/);
      expect(second.rollover).toBeNull();
      const live = execFileSync("tmux", ["-L", socket, "list-panes", "-a", "-F", "#{pane_id}"], {
        encoding: "utf8",
      });
      expect(live).not.toContain(`${first.tmux_pane}\n`);
    } catch (err) {
      dump();
      throw err;
    }
  }, 60_000);

  it("a flow continues in the fresh session with its next step", async () => {
    try {
      writeFileSync(pctFile, "85");
      expect(runTam(repo.dir, ["flow", "1", "--skills", "plan,write"]).code).toBe(0);
      await waitFor(() => {
        const r = db.prepare("SELECT status FROM flow_runs").get() as { status: string };
        return r.status === "done";
      }, 45_000);
      const steps = db.prepare("SELECT skill, status, session_id FROM steps ORDER BY id").all() as {
        skill: string;
        status: string;
        session_id: string;
      }[];
      expect(steps.map((s) => `${s.skill}:${s.status}`)).toEqual(["plan:done", "write:done"]);
      expect(steps[0]?.session_id).not.toBe(steps[1]?.session_id);
      expect(sessions()[0]).toMatchObject({ exit_reason: "rolled over" });
    } catch (err) {
      dump();
      throw err;
    }
  }, 60_000);
});

describe("tandem statusline", () => {
  const TAM = join(import.meta.dirname, "..", "bin", "tam.mjs");
  const run = (input: object, env: Record<string, string>, cwd: string) =>
    execFileSync(process.execPath, [TAM, "statusline"], {
      input: JSON.stringify(input),
      encoding: "utf8",
      cwd,
      env: { ...process.env, TAM_SESSION_ID: "", ...env },
    });

  it("shows the person's own status line, with the same input", () => {
    const repo = tempRepo();
    try {
      const claudeDir = join(repo.root, "claude");
      mkdirSync(claudeDir);
      writeFileSync(
        join(claudeDir, "settings.json"),
        JSON.stringify({ statusLine: { type: "command", command: "echo mine; cat" } }),
      );
      const input = { cwd: repo.dir, context_window: { used_percentage: 12 } };
      const out = run(input, { CLAUDE_CONFIG_DIR: claudeDir }, repo.dir);
      expect(out).toBe(`mine\n${JSON.stringify(input)}`);
      // a project's own setting wins over the user's
      mkdirSync(join(repo.dir, ".claude"));
      writeFileSync(
        join(repo.dir, ".claude", "settings.json"),
        JSON.stringify({ statusLine: { command: "echo project" } }),
      );
      expect(run(input, { CLAUDE_CONFIG_DIR: claudeDir }, repo.dir)).toBe("project\n");
    } finally {
      repo.cleanup();
    }
  });

  it("records context use and prints a short line when the person has none", () => {
    const repo = tempRepo();
    try {
      runTam(repo.dir, ["goal", "add", "g"]);
      runTam(repo.dir, ["task", "add", "Parser"]);
      const dbPath = join(repo.dir, ".git", "tam", "tam.db");
      const db = openDb(dbPath);
      const s = startSession(db, { taskId: 1, cwd: repo.dir });
      const out = run(
        { cwd: repo.dir, context_window: { used_percentage: 33.4, total_input_tokens: 66_800 } },
        { CLAUDE_CONFIG_DIR: join(repo.root, "none"), TAM_SESSION_ID: s.id, TAM_DB: dbPath },
        repo.dir,
      );
      expect(out).toBe("tandem #1 · 33% context\n");
      expect(db.prepare("SELECT context_pct, context_tokens FROM sessions").get()).toEqual({
        context_pct: 33.4,
        context_tokens: 66_800,
      });
      db.close();
      // garbage input still prints
      expect(
        execFileSync(process.execPath, [TAM, "statusline"], {
          input: "not json",
          encoding: "utf8",
          cwd: repo.dir,
          env: { ...process.env, CLAUDE_CONFIG_DIR: join(repo.root, "none"), TAM_SESSION_ID: "" },
        }),
      ).toBe("tandem\n");
    } finally {
      repo.cleanup();
    }
  });
});
