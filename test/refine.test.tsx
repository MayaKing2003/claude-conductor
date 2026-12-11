// Efficiency and navigation refinements (plans/5-refine.md).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  endSession,
  findSession,
  launchConfigDir,
  openDb,
  pruneLaunchConfigs,
  recordSessionStatus,
  removeLaunchConfig,
  resolveDbPath,
  saveCheckpoint,
  startSession,
} from "../src/core";
import { App, filterRows, KEYMAP, waitingQueue } from "../src/sidebar/App";
import { createRowCache, loadRows, type Row } from "../src/sidebar/model";
import { runTam, tempRepo } from "./helpers";

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function seed(db: Db, n: number) {
  const g = createGoal(db, { title: "g" }).id;
  for (let i = 0; i < n; i++) {
    const t = createTask(db, {
      goalId: g,
      title: `t${i}`,
      parentTaskId: i > 0 && i % 3 ? i : undefined,
    });
    const s = startSession(db, { taskId: t.id, cwd: "/" });
    endSession(db, s.id, null);
    saveCheckpoint(db, { taskId: t.id, nextSteps: [`next ${i}`] });
  }
}

describe("loadRows cost", () => {
  it("runs the same number of queries for 10 tasks as for 100", () => {
    const count = (n: number) => {
      const db = openDb(":memory:");
      seed(db, n);
      const spy = vi.spyOn(db, "prepare");
      loadRows(db, { all: true });
      const calls = spy.mock.calls.length;
      db.close();
      return calls;
    };
    expect(count(100)).toBe(count(10));
  });

  it("uses indexes for per-task session and handoff lookups (migration 3)", () => {
    const db = openDb(":memory:");
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(1) as { detail: string }[])
        .map((r) => r.detail)
        .join(" ");
    expect(plan("SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at")).toContain(
      "sessions_task",
    );
    expect(plan("SELECT * FROM handoffs WHERE child_task_id = ?")).toContain("handoffs_child");
    db.close();
  });
});

describe("createRowCache", () => {
  let repo: ReturnType<typeof tempRepo>;
  let a: Db;
  let b: Db;
  beforeEach(() => {
    repo = tempRepo();
    const path = resolveDbPath(repo.dir);
    a = openDb(path);
    b = openDb(path); // "another process"
    seed(a, 3);
  });
  afterEach(() => {
    a.close();
    b.close();
    repo.cleanup();
  });

  it("returns the same rows until another connection commits", () => {
    let now = 0;
    const cache = createRowCache(a, 15_000, () => now);
    const first = cache.load();
    expect(cache.load()).toBe(first); // nothing changed: same array, no re-render
    createTask(b, { goalId: 1, title: "from the CLI" });
    const second = cache.load();
    expect(second).not.toBe(first);
    expect(second.some((r) => r.kind === "task" && r.task.title === "from the CLI")).toBe(true);
    now = 16_000; // durations need a refresh now and then
    expect(cache.load()).not.toBe(second);
  });

  it("reloads after invalidate() (this connection's own writes) and for a new filter", () => {
    const cache = createRowCache(a, 15_000);
    const first = cache.load();
    createTask(a, { goalId: 1, title: "own write" }); // data_version doesn't see these
    expect(cache.load()).toBe(first);
    cache.invalidate();
    expect(cache.load()).not.toBe(first);
    const active = cache.load();
    expect(cache.load({ all: true })).not.toBe(active);
  });
});

describe("status_changed_at", () => {
  it("moves only when the status actually changes", async () => {
    const db = openDb(":memory:");
    seed(db, 1);
    const s = startSession(db, { taskId: 1, cwd: "/" });
    recordSessionStatus(db, s.id, "working");
    const first = findSession(db, s.id)?.statusChangedAt;
    await tick(5);
    recordSessionStatus(db, s.id, "working"); // PreToolUse, PostToolUse, … all say "working"
    expect(findSession(db, s.id)?.statusChangedAt).toBe(first);
    await tick(5);
    recordSessionStatus(db, s.id, "waiting");
    expect(findSession(db, s.id)?.statusChangedAt).not.toBe(first);
    db.close();
  });
});

describe("launch config cleanup", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  const fakeConfig = (dbPath: string, id: string) => {
    const dir = launchConfigDir(dbPath, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), "{}");
    return dir;
  };

  it("prunes configs of ended sessions, keeps live ones, ignores other names", () => {
    const dbPath = resolveDbPath(repo.dir);
    const db = openDb(dbPath);
    seed(db, 2);
    const live = startSession(db, { taskId: 1, cwd: "/" });
    const ended = db.prepare("SELECT id FROM sessions WHERE status = 'stopped' LIMIT 1").get() as {
      id: string;
    };
    const liveDir = fakeConfig(dbPath, live.id);
    const endedDir = fakeConfig(dbPath, ended.id);
    const orphan = fakeConfig(dbPath, "00000000-0000-4000-8000-000000000000");
    const other = join(launchConfigDir(dbPath, "x"), "..", "notes");
    mkdirSync(other, { recursive: true });

    expect(pruneLaunchConfigs(db, dbPath)).toBe(2);
    expect(existsSync(liveDir)).toBe(true);
    expect(existsSync(endedDir)).toBe(false);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(other)).toBe(true);
    removeLaunchConfig(dbPath, "../../etc"); // never builds a path from a non-id
    db.close();
  });

  it("`tandem session exited` removes that session's config", () => {
    const dbPath = resolveDbPath(repo.dir);
    const db = openDb(dbPath);
    seed(db, 1);
    const s = startSession(db, { taskId: 1, cwd: "/" });
    db.close();
    const dir = fakeConfig(dbPath, s.id);
    expect(runTam(repo.dir, ["session", "exited", s.id, "0"]).code).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("sidebar navigation", () => {
  const row = (id: number, extra: Partial<Record<string, unknown>> = {}): Row =>
    ({
      kind: "task",
      key: `t${id}`,
      depth: 0,
      guide: "",
      status: null,
      sessionId: null,
      task: { id, goalId: 1, title: `task ${id}`, lifecycle: "open", branch: null },
      nextStep: null,
      sessionCount: 0,
      since: null,
      statusSince: null,
      checkpointAt: null,
      verdict: null,
      unseen: 0,
      waitsFor: [],
      readyToLand: false,
      unreadHandoffs: 0,
      ...extra,
    }) as unknown as Row;
  const goal: Row = { kind: "goal", key: "g1", goalId: 1, title: "g", done: 0, total: 4 };
  const rows: Row[] = [
    goal,
    row(1, { status: "working", sessionId: "s1" }),
    row(2, { status: "waiting", sessionId: "s2", statusSince: "2026-01-01T10:05:00Z" }),
    row(3, { status: "waiting", sessionId: "s3", statusSince: "2026-01-01T10:00:00Z" }),
    row(4, { task: { id: 4, goalId: 1, title: "write docs", lifecycle: "open", branch: null } }),
  ];
  const keys = async (stdin: { write: (s: string) => void }, ...ks: string[]) => {
    for (const k of ks) {
      stdin.write(k);
      await tick(15);
    }
    await tick();
  };

  it("queues waiting tasks longest-waiting first", () => {
    expect(waitingQueue(rows).map((r) => (r.kind === "task" ? r.task.id : 0))).toEqual([3, 2]);
  });

  it("n jumps to the longest-waiting task, then the next", async () => {
    const open = vi.fn();
    const { stdin, lastFrame } = render(<App title="t" load={() => rows} open={open} />);
    await tick();
    expect(lastFrame()).toMatch(/!2 need you \S+/); // with how long the oldest has waited
    expect(lastFrame()).toMatch(/n next/);
    await keys(stdin, "n", "\r");
    expect(open).toHaveBeenLastCalledWith(3);
    await keys(stdin, "n", "\r");
    expect(open).toHaveBeenLastCalledWith(2);
    await keys(stdin, "n", "\r");
    expect(open).toHaveBeenLastCalledWith(3); // wraps
  });

  it("/ filters as you type, Enter keeps it, Esc clears it", async () => {
    const open = vi.fn();
    const { stdin, lastFrame } = render(<App title="t" load={() => rows} open={open} />);
    await tick();
    await keys(stdin, "/", "d", "o", "c");
    expect(lastFrame()).toContain("/ doc");
    expect(lastFrame()).toContain("#4 write docs");
    expect(lastFrame()).not.toContain("#1 task 1");
    await keys(stdin, "\r", "\r"); // keep filter, open the (only) match
    expect(open).toHaveBeenLastCalledWith(4);
    await keys(stdin, "\u001B");
    expect(lastFrame()).toContain("#1 task 1");
    expect(filterRows(rows, "#2").filter((r) => r.kind === "task")).toHaveLength(1);
  });

  it("g / G go to the first / last task", async () => {
    const open = vi.fn();
    const { stdin } = render(<App title="t" load={() => rows} open={open} />);
    await tick();
    await keys(stdin, "G", "\r");
    expect(open).toHaveBeenLastCalledWith(4);
    await keys(stdin, "g", "\r");
    expect(open).toHaveBeenLastCalledWith(1);
  });

  it("c creates a task in the selected task's goal; C a subtask of it", async () => {
    let next = 10;
    const create = vi.fn(() => next++);
    const { stdin, lastFrame } = render(
      <App title="t" load={() => rows} open={() => {}} create={create} />,
    );
    await tick();
    await keys(stdin, "c");
    expect(lastFrame()).toContain("New task");
    await keys(stdin, "Fix login", "\u007F", "n", "\r"); // typing, a backspace, Enter
    expect(create).toHaveBeenLastCalledWith({
      title: "Fix login",
      goalId: 1,
      parentTaskId: undefined,
    });
    expect(lastFrame()).toContain("created #10");
    await keys(stdin, "g", "C", "Sub", "\r");
    expect(create).toHaveBeenLastCalledWith({ title: "Sub", goalId: 1, parentTaskId: 1 });
    await keys(stdin, "c", "nope", "\u001B"); // Esc cancels
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("? lists every key from the same table as the footer", async () => {
    const { stdin, lastFrame } = render(
      <App title="t" load={() => rows} open={() => {}} create={() => 1} history={() => []} />,
    );
    await tick();
    await keys(stdin, "?");
    const f = lastFrame() ?? "";
    for (const k of ["⏎", "n", "/", "c", "C", "h", "a", "g G", "?"]) expect(f).toContain(k);
    expect(f).toContain("next: needs you, then news");
    // every help line fits the 38-column sidebar on one line
    for (const k of KEYMAP) expect(k.keys.length <= 7 && k.help.length <= 26).toBe(true);
    await keys(stdin, "x");
    expect(lastFrame()).toContain("#1 task 1");
  });

  it("rings the bell when another task starts needing you", async () => {
    let current = rows.slice(0, 3); // one waiting
    const bell = vi.fn();
    render(<App title="t" load={() => current} open={() => {}} bell={bell} intervalMs={10} />);
    await tick();
    expect(bell).not.toHaveBeenCalled();
    current = rows; // two waiting
    for (let i = 0; i < 100 && bell.mock.calls.length === 0; i++) await tick(10);
    await tick(50); // and it rings once, not on every poll
    expect(bell).toHaveBeenCalledTimes(1);
  });
});
