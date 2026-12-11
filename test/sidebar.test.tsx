import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "../src/core";
import {
  createGoal,
  createTask,
  type Db,
  endSession,
  type FlowRun,
  latestRuns,
  openDb,
  recordSessionStatus,
  runLine,
  saveCheckpoint,
  setTaskLifecycle,
  shQuote,
  startSession,
  submitHandoff,
  workspaceName,
} from "../src/core";
import { App } from "../src/sidebar/App";
import { loadRows, type Row } from "../src/sidebar/model";
import { runTam, tamJson, tempRepo } from "./helpers";

const tick = () => new Promise((r) => setTimeout(r, 30));

describe("loadRows", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it("carries the latest checkpoint's first next step", () => {
    const g = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId: g, title: "t" });
    saveCheckpoint(db, { taskId: t.id, nextSteps: ["old"] });
    saveCheckpoint(db, { taskId: t.id, nextSteps: ["write docs", "ship"] });
    const row = loadRows(db).find((r) => r.kind === "task");
    expect(row).toMatchObject({ nextStep: "write docs" });
  });

  it("runs the same number of queries however many tasks have flows, with runLine's lines", () => {
    const g = createGoal(db, { title: "g" }).id;
    const addRun = (status: string, position: number, last?: string) => {
      const t = createTask(db, { goalId: g, title: `t${status}` }).id;
      const run = db
        .prepare(
          "INSERT INTO flow_runs (task_id, name, skills, status, position) VALUES (?, 'default', ?, ?, ?) RETURNING id",
        )
        .get(t, JSON.stringify(["plan", "write", "test"]), status, position) as { id: number };
      if (last) {
        db.prepare(
          "INSERT INTO steps (task_id, run_id, skill, mode, status) VALUES (?, ?, 'plan', 'auto', ?)",
        ).run(t, run.id, last);
      }
    };
    const countQueries = () => {
      const prepare = db.prepare.bind(db);
      let n = 0;
      const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
        n++;
        return prepare(sql);
      });
      loadRows(db);
      spy.mockRestore();
      return n;
    };
    addRun("running", 1, "running");
    const one = countQueries();
    addRun("running", 1, "done");
    addRun("blocked", 0, "blocked");
    addRun("paused", 2);
    addRun("done", 2, "done");
    expect(countQueries()).toBe(one);
    const runs = latestRuns(db);
    const lines = loadRows(db).flatMap((r) =>
      r.kind === "task" && r.flow
        ? [[r.flow.line, runLine(db, runs.get(r.task.id) as FlowRun)]]
        : [],
    );
    expect(lines).toHaveLength(5);
    for (const [mine, core] of lines) expect(mine).toBe(core);
  });

  it("nests open tasks under goals and parents, with live status", () => {
    const g1 = createGoal(db, { title: "Ship OAuth" }).id;
    const g2 = createGoal(db, { title: "Docs" }).id;
    const a = createTask(db, { goalId: g1, title: "login" });
    createTask(db, { goalId: g1, title: "tests", parentTaskId: a.id });
    const closed = createTask(db, { goalId: g2, title: "old" });
    setTaskLifecycle(db, closed.id, "closed");
    const s = startSession(db, { taskId: a.id, cwd: "/r" });
    recordSessionStatus(db, s.id, "waiting");

    const rows = loadRows(db).map((r) =>
      r.kind === "goal" ? `G ${r.title}` : `${"  ".repeat(r.depth)}#${r.task.id} ${r.status}`,
    );
    expect(rows).toEqual(["G Ship OAuth", "#1 waiting", "  #2 null", "G Docs"]);
  });

  it("draws subtask guides, counts goal progress, and gathers detail facts", () => {
    const g = createGoal(db, { title: "g" }).id;
    const p = createTask(db, { goalId: g, title: "p" });
    const c1 = createTask(db, { goalId: g, title: "c1", parentTaskId: p.id });
    createTask(db, { goalId: g, title: "c1a", parentTaskId: c1.id });
    createTask(db, { goalId: g, title: "c2", parentTaskId: p.id });
    createTask(db, { goalId: g, title: "c2a", parentTaskId: 4 });
    const done = createTask(db, { goalId: g, title: "done" });
    setTaskLifecycle(db, done.id, "closed");
    const gone = createTask(db, { goalId: g, title: "gone" });
    setTaskLifecycle(db, gone.id, "archived");
    const s = startSession(db, { taskId: c1.id, cwd: "/r" });
    endSession(db, s.id, null);
    startSession(db, { taskId: c1.id, cwd: "/r" });
    saveCheckpoint(db, { taskId: c1.id, nextSteps: ["x"] });
    submitHandoff(db, { childTaskId: c1.id, outcome: "completed", summary: "ok" });

    const rows = loadRows(db);
    expect(rows[0]).toMatchObject({ kind: "goal", done: 1, total: 6 }); // archived not counted
    const tasks = rows.flatMap((r) => (r.kind === "task" ? [r] : []));
    expect(tasks.map((r) => `${r.guide}${r.task.title}`)).toEqual([
      "p",
      "├─ c1",
      "│  └─ c1a",
      "└─ c2",
      "   └─ c2a",
    ]);
    const c1row = tasks[1];
    expect(c1row).toMatchObject({ sessionCount: 2, status: "starting", unreadHandoffs: 0 });
    expect(c1row?.since).toEqual(expect.any(String));
    expect(c1row?.checkpointAt).toEqual(expect.any(String));
    expect(tasks[0]?.unreadHandoffs).toBe(1); // c1's handoff waits for p
  });
});

describe("<App>", () => {
  const task = (id: number, status: Row extends never ? never : any, depth = 0): Row => ({
    kind: "task",
    key: `t${id}`,
    depth,
    status,
    sessionId: status ? `s${id}` : null,
    task: { id, title: `task ${id}`, lifecycle: "open", branch: null } as any,
    guide: depth ? "└─ " : "",
    nextStep: null,
    sessionCount: status ? 1 : 0,
    since: null,
    statusSince: null,
    checkpointAt: null,
    verdict: null,
    unseen: 0,
    waitsFor: [],
    readyToLand: false,
    unreadHandoffs: 0,
  });
  const rows: Row[] = [
    { kind: "goal", key: "g1", goalId: 1, title: "Ship OAuth", done: 1, total: 4 },
    task(1, "working"),
    task(2, "waiting", 1),
    task(3, null),
  ];

  it("shows tasks with status badges and a needs-you count", () => {
    const { lastFrame } = render(<App title="tam · repo" load={() => rows} open={() => {}} />);
    const f = lastFrame() ?? "";
    expect(f).toMatch(/╭─+╮/); // header card
    expect(f).toMatch(/tam · repo +active/);
    expect(f).toContain("!1 needs you ●1 working");
    expect(f).toMatch(/Ship OAuth +1\/4/); // goal progress
    expect(f).toMatch(/└─ #2 task 2/); // subtask guide
    expect(f).toMatch(/#1 task 1.*● working/);
    expect(f).toMatch(/#2 task 2.*! needs you/);
    expect(f).toMatch(/#3 task 3.*· no agent/);
  });

  it("flags a task whose checkpoint claims didn't hold up", () => {
    const bad = {
      ...task(1, "idle"),
      verdict: "contradicted" as const,
      checkpointAt: new Date().toISOString(),
    };
    const { lastFrame } = render(
      <App title="t" load={() => [rows[0] as Row, bad]} open={() => {}} />,
    );
    const f = lastFrame() ?? "";
    expect(f).toMatch(/#1 task 1.*✗ ○ idle/);
    expect(f).toContain("· ✗ checks fail");
  });

  it("moves the selection and opens the selected task on Enter", async () => {
    const open = vi.fn();
    const { stdin, lastFrame } = render(<App title="t" load={() => rows} open={open} />);
    await tick();
    stdin.write("j"); // → #2
    await tick();
    stdin.write("\u001B[B"); // down arrow → #3
    await tick();
    stdin.write("\u001B[B"); // stays on last
    await tick();
    stdin.write("\r");
    await tick();
    expect(open).toHaveBeenCalledWith(3);
    stdin.write("k");
    await tick();
    stdin.write("\r");
    await tick();
    expect(open).toHaveBeenLastCalledWith(2);
    expect(lastFrame()).not.toContain("opening");
  });

  it("shows each task's next step under its title", () => {
    const withNext = [{ ...task(1, "idle"), nextStep: "add tests for div" } as Row, task(2, null)];
    const lines = (
      render(<App title="t" load={() => withNext} open={() => {}} />).lastFrame() ?? ""
    ).split("\n");
    const i = lines.findIndex((l) => l.includes("#1 task 1"));
    expect(lines[i + 1]).toMatch(/^ {3}→ add tests for div/);
    expect(lines[i + 2]).toContain("#2 task 2");
  });

  it("toggles between active and all tasks with `a`", async () => {
    const closed = {
      ...task(4, null),
      task: { id: 4, title: "task 4", lifecycle: "closed" } as any,
    } as Row;
    const load = vi.fn((f: { all?: boolean }) => (f.all ? [...rows, closed] : rows));
    const { stdin, lastFrame } = render(<App title="t" load={load} open={() => {}} />);
    await tick();
    expect(lastFrame()).not.toContain("task 4");
    expect(lastFrame()).toMatch(/│ t +active │/);
    stdin.write("a");
    await tick();
    expect(lastFrame()).toMatch(/#4 task 4.*✓ done/);
    expect(lastFrame()).toMatch(/│ t +all tasks │/);
    stdin.write("a");
    await tick();
    expect(lastFrame()).not.toContain("task 4");
  });

  it("shows the selected task's history with `h`, newest first, and goes back", async () => {
    const at = (m: number) => new Date(2026, 0, 1, 9, m).toISOString();
    const history = vi.fn((): HistoryEntry[] => [
      { at: at(0), taskId: 1, depth: 0, kind: "created", text: "created: task 1" },
      { at: at(5), taskId: 1, depth: 0, kind: "session-end", text: "session 1 ended after 5m" },
      { at: at(7), taskId: 5, depth: 1, kind: "handoff", text: "handed off to #1: completed" },
    ]);
    const { stdin, lastFrame } = render(
      <App title="t" load={() => rows} open={() => {}} history={history} />,
    );
    await tick();
    stdin.write("h");
    await tick();
    expect(history).toHaveBeenCalledWith(1);
    const f = lastFrame() ?? "";
    expect(f).toMatch(/│ History +│\n│ #1 task 1 +│/);
    const lines = f.split("\n");
    const idx = (s: string) => lines.findIndex((l) => l.includes(s));
    expect(idx("09:07   ↩ #5 handed off")).toBeGreaterThan(-1);
    expect(idx("handed off")).toBeLessThan(idx("session 1 ended"));
    expect(idx("session 1 ended")).toBeLessThan(idx("created: task 1"));
    stdin.write("h");
    await tick();
    expect(lastFrame()).toMatch(/#1 task 1.*● working/);
  });

  it("shows a detail card for the selected task", async () => {
    const r = {
      ...task(1, "idle"),
      task: { id: 1, title: "task 1", lifecycle: "open", branch: "tandem/1-x" } as any,
      sessionCount: 3,
      since: new Date(Date.now() - 12 * 60_000).toISOString(),
      statusSince: new Date(Date.now() - 3 * 60_000).toISOString(),
      checkpointAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      unreadHandoffs: 2,
    } as Row;
    const f = render(<App title="t" load={() => [r]} open={() => {}} />).lastFrame() ?? "";
    expect(f).toContain("○ idle for 3m · up 12m");
    expect(f).toContain("3 sessions · saved 5m ago");
    expect(f).toContain("⎇ tandem/1-x");
    expect(f).toContain("↩ 2 subtask results waiting");
    expect(f).toMatch(/⏎ open +\/ find +\? keys *$/m);
  });

  it("shows open errors instead of crashing", async () => {
    const { stdin, lastFrame } = render(
      <App
        title="t"
        load={() => rows}
        open={() => {
          throw new Error("task #1 is closed");
        }}
      />,
    );
    await tick();
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toContain("task #1 is closed");
  });
});

describe("tandem sidebar in tmux (end to end)", () => {
  const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  const tmux = (...a: string[]) =>
    execFileSync("tmux", ["-L", socket, ...a], { encoding: "utf8" }).trim();
  beforeEach(() => {
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
  });
  afterEach(() => {
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    repo.cleanup();
  });

  it("renders tasks, starts one on Enter, and notices a killed agent pane", async () => {
    const env = { TAM_TMUX_SOCKET: socket };
    runTam(repo.dir, ["goal", "add", "Ship OAuth"]);
    runTam(repo.dir, ["task", "add", "Login page"]);
    // the sidebar launches agents itself, so the fake agent must be in the tmux env
    tmux("new-session", "-d", "-s", "bootstrap");
    tmux(
      "set-environment",
      "-g",
      "TAM_AGENT_CMD",
      `FAKE_OUT=/dev/null ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
    );
    tmux("set-option", "-g", "remain-on-exit", "on"); // keep a crashed sidebar's output
    expect(runTam(repo.dir, ["ui", "--no-attach"], env).code).toBe(0);
    const name = workspaceName(repo.dir);
    const sidebar = tmux(
      "list-panes",
      "-t",
      `=${name}:main`,
      "-f",
      "#{==:#{@tam_role},sidebar}",
      "-F",
      "#{pane_id}",
    );
    const screen = () => tmux("capture-pane", "-p", "-t", sidebar);
    const until = async (pred: () => boolean, what: string) => {
      for (let i = 0; i < 100 && !pred(); i++) await new Promise((r) => setTimeout(r, 100));
      if (!pred()) {
        const panes = tmux(
          "list-panes",
          "-a",
          "-F",
          "#{pane_id} dead=#{pane_dead} status=#{pane_dead_status} cmd=#{pane_current_command} #{pane_width}x#{pane_height}",
        );
        throw new Error(`timed out waiting for ${what}:\n${screen()}\n--- panes\n${panes}`);
      }
    };

    await until(() => screen().includes("#1 Login page"), "task row");
    expect(screen()).toContain("· no agent");

    tmux("send-keys", "-t", sidebar, "Enter");
    await until(() => /starting|idle|working/.test(screen()), "session to start");
    const pane = tamJson(repo.dir, ["task", "show", "1"]).data.session.tmuxPane;
    const inView = tmux("list-panes", "-t", `=${name}:main`, "-F", "#{pane_id} #{@tam_role}");
    expect(inView).toContain(`${pane} agent`);

    tmux("kill-pane", "-t", pane);
    await until(() => screen().includes("· no agent"), "dead pane to be noticed");
    expect(tamJson(repo.dir, ["session", "list", "--all"]).data[0].exitReason).toBe("pane gone");
    // and the layout healed: something is back on the right
    expect(tmux("list-panes", "-t", `=${name}:main`, "-F", "#{@tam_role}")).toContain("home");
  }, 30_000);
});
