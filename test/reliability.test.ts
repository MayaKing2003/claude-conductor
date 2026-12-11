// The proposal's two reliability targets: status changes reach the sidebar within a second,
// and saved checkpoints survive the process being killed at any moment.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  listCheckpoints,
  openDb,
  resolveDbPath,
  startSession,
} from "../src/core";
import { loadRows } from "../src/sidebar/model";
import { tempRepo } from "./helpers";

const TAM_BIN = join(import.meta.dirname, "..", "bin", "tam.mjs");
const WRITER = join(import.meta.dirname, "fixtures", "checkpoint-writer.mjs");
/** How often the sidebar reloads its rows (App's default `intervalMs`). */
const SIDEBAR_POLL_MS = 500;
const KILL_RUNS = Number(process.env.TAM_KILL_RUNS) || 50;

let repo: ReturnType<typeof tempRepo>;
let dbPath: string;
let taskId: number;
let sessionId: string;
beforeEach(() => {
  repo = tempRepo();
  dbPath = resolveDbPath(repo.dir);
  const db = openDb(dbPath);
  taskId = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "t" }).id;
  sessionId = startSession(db, { taskId, cwd: repo.dir }).id;
  db.close();
});
afterEach(() => repo.cleanup());

describe("status latency", () => {
  it("95% of status changes reach the sidebar within 1 second", () => {
    const steps = [
      { event: "UserPromptSubmit", input: { prompt: "go" }, status: "working" },
      {
        event: "Notification",
        input: { notification_type: "permission_prompt" },
        status: "waiting",
      },
      { event: "PostToolUse", input: {}, status: "working" },
      { event: "Stop", input: {}, status: "idle" },
    ];
    const db = openDb(dbPath);
    const latencies: number[] = [];
    for (let i = 0; i < 20; i++) {
      const step = steps[i % steps.length] as (typeof steps)[number];
      const start = performance.now();
      // the hook runs as Claude Code runs it: a separate `tandem hook <Event>` process
      const r = spawnSync(process.execPath, [TAM_BIN, "hook", step.event], {
        cwd: repo.dir,
        input: JSON.stringify(step.input),
        env: { ...process.env, TAM_DB: dbPath, TAM_SESSION_ID: sessionId },
      });
      expect(r.status).toBe(0);
      const row = loadRows(db).find((x) => x.kind === "task" && x.task.id === taskId);
      expect(row?.kind === "task" && row.status).toBe(step.status);
      // worst case: the change lands just after a reload, so it waits one whole poll
      latencies.push(performance.now() - start + SIDEBAR_POLL_MS);
    }
    db.close();
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1] as number;
    expect(p95).toBeLessThan(1000);
  });
});

describe("forced-kill durability", () => {
  it(`keeps every committed checkpoint across ${KILL_RUNS} forced kills`, async () => {
    const committed: number[] = [];
    for (let run = 0; run < KILL_RUNS; run++) {
      const ids = await new Promise<number[]>((resolve, reject) => {
        const child = spawn(process.execPath, [WRITER], {
          env: { ...process.env, DB: dbPath, TASK: String(taskId) },
          stdio: ["ignore", "pipe", "inherit"],
        });
        const seen: number[] = [];
        let buf = "";
        // kill after a varying number of saves, so it dies at different points in a write
        const killAfter = 1 + (run % 7);
        child.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString();
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const l of lines) if (l) seen.push(Number(l));
          if (seen.length >= killAfter) child.kill("SIGKILL");
        });
        child.on("error", reject);
        child.on("exit", () => resolve(seen));
      });
      expect(ids.length).toBeGreaterThan(0);
      committed.push(...ids);
    }
    const db = openDb(dbPath);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    const saved = new Set(listCheckpoints(db, taskId, 1e6).map((c) => c.id));
    db.close();
    expect(committed.filter((id) => !saved.has(id))).toEqual([]);
  }, 120_000);
});
