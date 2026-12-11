import Database from "better-sqlite3";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatCatchUp, formatInbox } from "../src/cli/sessions";
import {
  catchUp,
  createGoal,
  createTask,
  type Db,
  endSession,
  lastViewed,
  markViewed,
  openDb,
  openRepoDb,
  recordSessionStatus,
  saveCheckpoint,
  startSession,
  submitHandoff,
  unseenCounts,
} from "../src/core";
import { migrate } from "../src/core/db";
import { MIGRATIONS } from "../src/core/schema";
import { App } from "../src/sidebar/App";
import { inboxQueue, loadRows, type TaskRow } from "../src/sidebar/model";
import { runTam, tempRepo } from "./helpers";

const tick = () => new Promise((r) => setTimeout(r, 30));
// Timestamps have millisecond resolution; make sure "after you looked" is strictly later.
const later = () => new Promise((r) => setTimeout(r, 5));

describe("since you last looked", () => {
  let db: Db;
  let g: number;
  beforeEach(() => {
    db = openDb(":memory:");
    g = createGoal(db, { title: "g" }).id;
  });
  afterEach(() => db.close());

  it("counts the task's own events and its subtasks' results, until you look", async () => {
    const t = createTask(db, { goalId: g, title: "Login" });
    expect(unseenCounts(db).get(t.id)).toBeUndefined();
    markViewed(db, t.id);
    await later();
    const s = startSession(db, { taskId: t.id, cwd: "/r" });
    saveCheckpoint(db, { taskId: t.id, completed: ["form"], nextSteps: ["tests"] });
    const child = createTask(db, { goalId: g, title: "Tokens", parentTaskId: t.id });
    await later();
    saveCheckpoint(db, { taskId: child.id, completed: ["child work"] }); // news on the child
    submitHandoff(db, { childTaskId: child.id, outcome: "completed", summary: "JWT done" });
    endSession(db, s.id, null);

    expect(unseenCounts(db).get(t.id)).toBe(4); // checkpoint, subtask, handoff, session end
    const c = catchUp(db, t.id);
    expect(c.viewedAt).toEqual(expect.any(String));
    expect(c.entries.map((e) => e.kind).sort()).toEqual([
      "checkpoint",
      "created",
      "handoff",
      "session-end",
    ]);
    expect(c.entries).toHaveLength(unseenCounts(db).get(t.id) ?? -1);
    expect(unseenCounts(db).get(child.id)).toBe(1); // its own checkpoint

    markViewed(db, t.id);
    expect(unseenCounts(db).get(t.id)).toBeUndefined();
    expect(catchUp(db, t.id).entries).toEqual([]);
  });

  it("starts existing tasks as seen when upgrading, so nothing old shows as new", () => {
    const old = new Database(":memory:") as unknown as Db;
    old.pragma("foreign_keys = ON");
    migrate(old, MIGRATIONS.slice(0, 5));
    const t = createTask(old, { goalId: createGoal(old, { title: "g" }).id, title: "t" });
    // the columns of that schema version, not today's saveCheckpoint
    old
      .prepare("INSERT INTO checkpoints (task_id, completed) VALUES (?, ?)")
      .run(t.id, JSON.stringify(["x"]));
    migrate(old);
    expect(lastViewed(old, t.id)).toEqual(expect.any(String));
    expect(unseenCounts(old).size).toBe(0);
    old.close();
  });

  it("orders the inbox: waiting longest first, then failed checks, then most news", async () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((title) =>
      createTask(db, { goalId: g, title }),
    );
    for (const t of [a, b, c, d, e]) markViewed(db, t?.id ?? 0);
    await later();
    const sb = startSession(db, { taskId: b?.id ?? 0, cwd: "/r" });
    recordSessionStatus(db, sb.id, "waiting");
    await later();
    const sa = startSession(db, { taskId: a?.id ?? 0, cwd: "/r" });
    recordSessionStatus(db, sa.id, "waiting");
    const cp = saveCheckpoint(db, {
      taskId: c?.id ?? 0,
      verification: [{ command: "x", result: "passed" }],
    });
    db.prepare(
      "INSERT INTO verifications (checkpoint_id, task_id, verdict, results) VALUES (?, ?, 'contradicted', '[]')",
    ).run(cp.id, c?.id);
    saveCheckpoint(db, { taskId: d?.id ?? 0 });
    saveCheckpoint(db, { taskId: e?.id ?? 0 });
    saveCheckpoint(db, { taskId: e?.id ?? 0 });
    const q = inboxQueue(loadRows(db));
    expect(q.map((i) => [i.row.task.title, i.reason])).toEqual([
      ["b", "needs-you"],
      ["a", "needs-you"],
      ["c", "checks-fail"],
      ["e", "news"],
      ["d", "news"],
    ]);
    expect(formatInbox([])).toBe("Nothing needs you. Inbox zero.");
  });

  it("formats the catch-up for tandem open", () => {
    const now = "2026-12-09T12:00:00.000Z";
    const text = formatCatchUp(
      {
        taskId: 3,
        viewedAt: "2026-12-09T10:00:00.000Z",
        since: "2026-12-09T10:00:00.000Z",
        entries: [
          {
            at: "2026-12-09T11:00:00.000Z",
            taskId: 3,
            depth: 0,
            kind: "checkpoint",
            text: "checkpoint: form",
          },
          {
            at: "2026-12-09T11:30:00.000Z",
            taskId: 4,
            depth: 1,
            kind: "handoff",
            text: "handed off",
          },
        ],
      },
      now,
    );
    expect(text.split("\n")).toEqual([
      "#3: 2 new since you last looked (2h ago)",
      expect.stringMatching(/^ {2}◆ \d\d-\d\d \d\d:\d\d checkpoint: form$/),
      expect.stringMatching(/^ {2}↩ \d\d-\d\d \d\d:\d\d #4 handed off$/),
    ]);
    expect(formatCatchUp({ taskId: 1, viewedAt: null, since: now, entries: [] })).toBe("");
  });
});

describe("<App> news", () => {
  const row = (id: number, over: Partial<TaskRow> = {}): TaskRow => ({
    kind: "task",
    key: `t${id}`,
    depth: 0,
    status: null,
    sessionId: null,
    task: { id, title: `task ${id}`, lifecycle: "open", branch: null } as TaskRow["task"],
    guide: "",
    nextStep: null,
    sessionCount: 0,
    since: null,
    statusSince: null,
    checkpointAt: null,
    verdict: null,
    unreadHandoffs: 0,
    unseen: 0,
    waitsFor: [],
    readyToLand: false,
    ...over,
  });

  it("marks tasks with news and shows the latest in the detail card", async () => {
    const rows = [
      { kind: "goal" as const, key: "g1", goalId: 1, title: "G", done: 0, total: 2 },
      row(1),
      row(2, { unseen: 2 }),
    ];
    const { stdin, lastFrame } = render(
      <App
        title="t"
        load={() => rows}
        open={() => {}}
        catchUp={() => [
          {
            at: "2026-12-09T11:00:00.000Z",
            taskId: 2,
            depth: 0,
            kind: "checkpoint",
            text: "checkpoint: parser",
          },
          {
            at: "2026-12-09T11:05:00.000Z",
            taskId: 2,
            depth: 0,
            kind: "session-end",
            text: "session 1 ended",
          },
        ]}
      />,
    );
    await tick();
    expect(lastFrame()).toMatch(/#2 task 2.*• · no agent/);
    expect(lastFrame()).not.toContain("new since you looked"); // #1 is selected
    stdin.write("n"); // the inbox jumps to the task with news
    await tick();
    const f = lastFrame() ?? "";
    expect(f).toContain("• 2 new since you looked");
    expect(f).toContain("◆ checkpoint: parser");
    expect(f).toContain("■ session 1 ended");
  });
});

describe("tandem inbox", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("lists tasks with news and the latest event", async () => {
    const db = openRepoDb(repo.dir);
    const t = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Parser" });
    markViewed(db, t.id);
    await later();
    saveCheckpoint(db, { taskId: t.id, completed: ["tokenizer"] });
    db.close();
    const r = runTam(repo.dir, ["inbox"], { NO_COLOR: "1" });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("• #1 Parser  1 new  tandem open 1\n    latest: checkpoint: tokenizer\n");
  });
});
