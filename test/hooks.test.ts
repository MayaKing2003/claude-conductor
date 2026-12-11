import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  endSession,
  getSession,
  listHandoffs,
  openDb,
  resolveDbPath,
  type Session,
  saveCheckpoint,
  startSession,
  submitHandoff,
} from "../src/core";
import { handleHook, notificationStatus, registerContextProvider } from "../src/hooks";
import { runTam, tempRepo } from "./helpers";

describe("handleHook", () => {
  let db: Db;
  let s: Session;
  beforeEach(() => {
    db = openDb(":memory:");
    const goalId = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId, title: "t" });
    s = startSession(db, { taskId: t.id, cwd: "/repo" });
  });
  afterEach(() => db.close());
  const status = () => getSession(db, s.id).status;

  it("walks a session through a typical turn", () => {
    handleHook(db, s.id, "SessionStart", { source: "startup" });
    expect(status()).toBe("idle");
    handleHook(db, s.id, "UserPromptSubmit", { prompt: "hi" });
    expect(status()).toBe("working");
    handleHook(db, s.id, "PreToolUse", {});
    expect(status()).toBe("working");
    handleHook(db, s.id, "PermissionRequest", { tool_name: "Bash" });
    expect(status()).toBe("waiting");
    handleHook(db, s.id, "Notification", { notification_type: "permission_prompt" });
    expect(status()).toBe("waiting");
    handleHook(db, s.id, "PostToolUse", {});
    expect(status()).toBe("working");
    handleHook(db, s.id, "Stop", {});
    expect(status()).toBe("idle");
    handleHook(db, s.id, "SessionEnd", { reason: "logout" });
    expect(getSession(db, s.id)).toMatchObject({
      status: "stopped",
      exitReason: "session end: logout",
    });
  });

  it("ignores events for stopped or unknown sessions", () => {
    endSession(db, s.id, "replaced");
    handleHook(db, s.id, "UserPromptSubmit", {});
    expect(getSession(db, s.id)).toMatchObject({ status: "stopped", exitReason: "replaced" });
    expect(handleHook(db, "nope", "Stop", {})).toBeUndefined();
  });

  it("tracks Claude's session id when it changes", () => {
    handleHook(db, s.id, "SessionStart", { source: "clear", session_id: "new-claude-id" });
    expect(getSession(db, s.id).claudeSessionId).toBe("new-claude-id");
  });

  it("returns additionalContext from registered providers", () => {
    registerContextProvider((_db, sess, event) =>
      event === "SessionStart" ? `brief for ${sess.taskId}` : undefined,
    );
    const out = handleHook(db, s.id, "SessionStart", {});
    expect(out?.hookSpecificOutput?.hookEventName).toBe("SessionStart");
    expect(out?.hookSpecificOutput?.additionalContext).toMatch(/brief for 1$/);
    expect(handleHook(db, s.id, "Stop", {})).toBeUndefined();
  });

  it("injects the task brief at SessionStart, not on other events", () => {
    saveCheckpoint(db, { taskId: s.taskId, nextSteps: ["wire the callback route"] });
    const ctx = handleHook(db, s.id, "SessionStart", { source: "startup" })?.hookSpecificOutput
      ?.additionalContext;
    expect(ctx).toContain("[tandem] Saved context");
    expect(ctx).toContain("# tandem task #1: t");
    expect(ctx).toContain("1. wire the callback route");
    expect(handleHook(db, s.id, "PostToolUse", {})).toBeUndefined();
  });

  it("delivers child handoffs once, with the user's next prompt", () => {
    const child = createTask(db, { goalId: 1, title: "Write tests", parentTaskId: s.taskId });
    submitHandoff(db, {
      childTaskId: child.id,
      outcome: "completed",
      summary: "12 tests added, all passing",
      git: { branch: "tandem/2-write-tests", commit: "abcdef123" },
    });
    expect(handleHook(db, s.id, "Stop", {})).toBeUndefined(); // not mid-turn
    const ctx = handleHook(db, s.id, "UserPromptSubmit", { prompt: "status?" })?.hookSpecificOutput
      ?.additionalContext;
    expect(ctx).toContain("A delegated child task has reported back");
    expect(ctx).toContain('Child #2 "Write tests" — completed (tandem/2-write-tests @ abcdef1)');
    expect(ctx).toContain("`tandem/2-write-tests`, not merged");
    expect(listHandoffs(db, s.taskId)).toEqual([]);
    expect(handleHook(db, s.id, "UserPromptSubmit", { prompt: "again" })).toBeUndefined();
  });

  it("maps notifications to statuses", () => {
    expect(notificationStatus({ notification_type: "permission_prompt" })).toBe("waiting");
    expect(notificationStatus({ notification_type: "idle_prompt" })).toBe("idle");
    expect(notificationStatus({ notification_type: "auth_success" })).toBeUndefined();
    expect(notificationStatus({ message: "Claude needs your permission to use Bash" })).toBe(
      "waiting",
    );
    expect(notificationStatus({ message: "Claude is waiting for your input" })).toBe("idle");
  });
});

describe("tam hook (CLI)", () => {
  let repo: ReturnType<typeof tempRepo>;
  let dbPath: string;
  let sessionId: string;
  beforeEach(() => {
    repo = tempRepo();
    dbPath = resolveDbPath(repo.dir);
    const db = openDb(dbPath);
    const t = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "t" });
    sessionId = startSession(db, { taskId: t.id, cwd: repo.dir }).id;
    db.close();
  });
  afterEach(() => repo.cleanup());
  const hook = (event: string, input: object | string, env: Record<string, string> = {}) =>
    runTam(
      repo.root,
      ["hook", event],
      { TAM_DB: dbPath, TAM_SESSION_ID: sessionId, ...env },
      typeof input === "string" ? input : JSON.stringify(input),
    );
  const statusNow = () => {
    const db = openDb(dbPath);
    const st = getSession(db, sessionId).status;
    db.close();
    return st;
  };

  it("prints the brief as hook JSON on SessionStart", () => {
    const r = hook("SessionStart", { hook_event_name: "SessionStart", source: "startup" });
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("starting fresh");
  });

  it("updates status from stdin JSON and prints nothing", () => {
    const r = hook("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "go" });
    expect(r).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(statusNow()).toBe("working");
  });

  it("never fails the agent: bad input is logged, exit 0", () => {
    const r = hook("Stop", "{not json");
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    const log = join(repo.dir, ".git", "tam", "hooks.log");
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toMatch(/Stop .* \[INTERNAL\]/);
    expect(hook("Bogus", {}).code).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("unknown hook event: Bogus");
  });

  it("does nothing for sessions tam doesn't manage", () => {
    const r = runTam(repo.root, ["hook", "Stop"], { TAM_SESSION_ID: "", TAM_DB: "" }, "{}");
    expect(r).toMatchObject({ code: 0, stdout: "" });
    expect(statusNow()).toBe("starting");
  });
});
