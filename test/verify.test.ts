import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  getTaskContext,
  getTaskHistory,
  historyEntries,
  listVerifications,
  openRepoDb,
  saveCheckpoint,
  verifyTask,
} from "../src/core";
import { loadRows } from "../src/sidebar/model";
import { runTam, tamJson, tempRepo } from "./helpers";

describe("verifyTask", () => {
  let repo: ReturnType<typeof tempRepo>;
  let db: Db;
  let taskId: number;
  beforeEach(() => {
    repo = tempRepo();
    db = openRepoDb(repo.dir);
    const g = createGoal(db, { title: "g" }).id;
    taskId = createTask(db, { goalId: g, title: "Add login" }).id;
  });
  afterEach(() => {
    db.close();
    repo.cleanup();
  });
  const record = (verification: { command: string; result: "passed" | "failed" | "not_run" }[]) =>
    saveCheckpoint(db, { taskId, verification });

  it("re-runs recorded commands in the task's checkout and confirms true claims", () => {
    writeFileSync(join(repo.dir, "ok.txt"), "x");
    record([
      { command: "test -f ok.txt", result: "passed" },
      { command: "exit 3", result: "failed" },
      { command: "never-ran", result: "not_run" },
    ]);
    const v = verifyTask(db, taskId, { cwd: repo.dir });
    expect(v.verdict).toBe("verified");
    expect(v.results.map((r) => [r.command, r.result, r.exitCode])).toEqual([
      ["test -f ok.txt", "passed", 0],
      ["exit 3", "failed", 3],
    ]);
    expect(listVerifications(db, taskId)).toHaveLength(1);
    expect(loadRows(db).find((r) => r.kind === "task")).toMatchObject({ verdict: "verified" });
  });

  it("marks the checkpoint contradicted and tells the next agent", () => {
    record([{ command: "echo boom; exit 1", result: "passed" }]);
    const v = verifyTask(db, taskId, { cwd: repo.dir });
    expect(v.verdict).toBe("contradicted");
    expect(v.results[0]?.output).toBe("boom");
    const ctx = getTaskContext(db, taskId);
    expect(ctx.latestVerification?.id).toBe(v.id);
    expect(ctx.brief).toContain("- `echo boom; exit 1`: failed — the checkpoint said passed");
    expect(ctx.brief).toContain("Don't rely on the checkpoint's claims");
    const entries = historyEntries(getTaskHistory(db, taskId));
    expect(entries.at(-1)).toMatchObject({
      kind: "verify",
      text: expect.stringMatching(/^contradicted: /),
    });
    // a newer checkpoint starts clean
    record([{ command: "true", result: "passed" }]);
    expect(getTaskContext(db, taskId).latestVerification).toBeNull();
    expect(loadRows(db).find((r) => r.kind === "task")).toMatchObject({ verdict: null });
  });

  it("times out a hung command", () => {
    record([{ command: "sleep 5", result: "passed" }]);
    const v = verifyTask(db, taskId, { cwd: repo.dir, timeoutMs: 200 });
    expect(v.results[0]?.result).toBe("timed_out");
    expect(v.verdict).toBe("contradicted");
  });

  it("explains when there is nothing to run", () => {
    expect(() => verifyTask(db, taskId, { cwd: repo.dir })).toThrow(/no checkpoint/);
    record([{ command: "x", result: "not_run" }]);
    expect(() => verifyTask(db, taskId, { cwd: repo.dir })).toThrow(/no commands that were run/);
  });
});

describe("tandem verify", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
    const db = openRepoDb(repo.dir);
    const g = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId: g, title: "t" });
    saveCheckpoint(db, {
      taskId: t.id,
      verification: [
        { command: "true", result: "passed" },
        { command: "false", result: "passed" },
      ],
    });
    db.close();
  });
  afterEach(() => repo.cleanup());

  it("lists commands with --dry-run without running them", () => {
    const r = tamJson(repo.dir, ["verify", "1", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.data.commands.map((c: { command: string }) => c.command)).toEqual(["true", "false"]);
    expect(
      tamJson(repo.dir, ["history", "1"]).data.entries.some(
        (e: { kind: string }) => e.kind === "verify",
      ),
    ).toBe(false);
  });

  it("prints each result and exits 1 when a claim doesn't hold", () => {
    const r = runTam(repo.dir, ["verify", "1"], { NO_COLOR: "1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("[1/2] true");
    expect(r.stdout).toMatch(/✓ passed {2}true {2}\S+ {2}as recorded/);
    expect(r.stdout).toMatch(/✗ failed {2}false {2}\S+ {2}checkpoint said passed/);
    expect(r.stdout).toContain("✗ contradicted");
  });
});
