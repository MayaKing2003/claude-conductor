// Keyboard shortcuts: the sidebar's keys, and the tmux keys tam sets up in a workspace.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACK_COMMAND, focusSidebar, shQuote, workspaceName } from "../src/core";
import { App, editText, moveBy } from "../src/sidebar/App";
import type { Row } from "../src/sidebar/model";
import { runTam, tamJson, tempRepo } from "./helpers";

const tick = () => new Promise((r) => setTimeout(r, 30));
const KEY = {
  tab: "\t",
  home: "\u001B[H",
  end: "\u001B[F",
  pageDown: "\u001B[6~",
  ctrlC: "\u0003",
  ctrlN: "\u000E",
  ctrlU: "\u0015",
  ctrlW: "\u0017",
  esc: "\u001B",
};

const task = (id: number, status: "working" | null): Row => ({
  kind: "task",
  key: `t${id}`,
  depth: 0,
  status,
  sessionId: status ? `s${id}` : null,
  task: { id, title: `task ${id}`, lifecycle: "open", branch: null } as any,
  guide: "",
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
  { kind: "goal", key: "g1", goalId: 1, title: "G", done: 0, total: 3 },
  task(1, null),
  task(2, "working"),
  task(3, null),
];

describe("key helpers", () => {
  it("moves with ctrl+n / ctrl+p like arrows, and ignores other ctrl keys", () => {
    expect(moveBy("n", { ctrl: true })).toBe(1);
    expect(moveBy("p", { ctrl: true })).toBe(-1);
    expect(moveBy("j", { ctrl: true })).toBe(0);
    expect(moveBy("jj", {})).toBe(2);
  });

  it("edits text fields with ctrl+u and ctrl+w", () => {
    expect(editText("fix the login", "u", { ctrl: true })).toBe("");
    expect(editText("fix the login", "w", { ctrl: true })).toBe("fix the ");
    expect(editText("fix the ", "w", { ctrl: true })).toBe("fix ");
    expect(editText("abc", "w", {})).toBeUndefined();
  });
});

describe("sidebar keys", () => {
  const app = (extra: Partial<Parameters<typeof App>[0]> = {}) => {
    const props = { stop: vi.fn(), detach: vi.fn(), focusAgent: vi.fn(() => true), ...extra };
    const r = render(<App title="t" load={() => rows} open={() => {}} {...props} />);
    return { ...r, ...props };
  };

  it("s picks a skill and runs it on the selected task", async () => {
    const runStep = vi.fn();
    const skills = () => [
      { name: "plan", summary: "Plan a change." },
      { name: "write", summary: "Write it." },
    ];
    const { stdin, lastFrame } = app({ runStep, skills });
    await tick();
    expect(lastFrame()).toContain("skill");
    stdin.write("s");
    await tick();
    expect(lastFrame()).toContain("Run a skill on #1");
    expect(lastFrame()).toContain("2 write");
    stdin.write(KEY.esc);
    await tick();
    expect(lastFrame()).not.toContain("Run a skill");
    stdin.write("j");
    await tick();
    stdin.write("s");
    await tick();
    stdin.write("2");
    await tick();
    expect(runStep).toHaveBeenCalledWith(2, "write");
    expect(lastFrame()).toContain("sending write to #2");
  });

  it("s says how many skills didn't fit on the number keys", async () => {
    const skills = () =>
      Array.from({ length: 12 }, (_, i) => ({ name: `skill${i + 1}`, summary: "" }));
    const { stdin, lastFrame } = app({ runStep: vi.fn(), skills });
    await tick();
    stdin.write("s");
    await tick();
    expect(lastFrame()).toContain("9 skill9");
    expect(lastFrame()).not.toContain("skill10");
    expect(lastFrame()).toContain("+3 more: tandem step 1 <skill>");
  });

  it("s shows why a step can't run", async () => {
    const runStep = vi.fn(() => {
      throw new Error("task #1's agent is busy");
    });
    const { stdin, lastFrame } = app({ runStep, skills: () => [{ name: "plan", summary: "" }] });
    await tick();
    stdin.write("s");
    await tick();
    stdin.write("1");
    await tick();
    expect(lastFrame()).toContain("busy");
  });

  it("the detail card shows the task's latest step", async () => {
    const withStep = rows.map((r) =>
      r.kind === "task" && r.task.id === 1
        ? {
            ...r,
            step: {
              skill: "plan",
              status: "done",
              mode: "step",
              summary: "wrote plans/3-login.md",
              input: "",
            } as never,
          }
        : r,
    );
    const r = render(<App title="t" load={() => withStep} open={() => {}} />);
    await tick();
    expect(r.lastFrame()).toContain("▸ plan done · wrote plans/3-login.md");
  });

  it("f asks before starting the flow, and resumes a paused one", async () => {
    const flow = { skills: () => ["plan", "write"], start: vi.fn(), resume: vi.fn() };
    const paused = rows.map((r) =>
      r.kind === "task" && r.task.id === 3
        ? {
            ...r,
            flow: {
              name: "default",
              line: "plan ✓ write ‖",
              status: "paused" as const,
              reason: "you typed a message",
            },
          }
        : r,
    );
    const r = render(<App title="t" load={() => paused} open={() => {}} flow={flow} />);
    await tick();
    r.stdin.write("f");
    await tick();
    expect(r.lastFrame()).toContain("Run the flow on #1?");
    expect(r.lastFrame()).toContain("plan → write");
    r.stdin.write("n");
    await tick();
    expect(flow.start).not.toHaveBeenCalled();
    r.stdin.write("f");
    await tick();
    r.stdin.write("y");
    await tick();
    expect(flow.start).toHaveBeenCalledWith(1);
    r.stdin.write("G"); // → #3, paused
    await tick();
    expect(r.lastFrame()).toContain("» plan ✓ write ‖ · you typed a message");
    r.stdin.write("f");
    await tick();
    expect(flow.resume).toHaveBeenCalledWith(3);
  });

  it("x asks before stopping the selected task's agent", async () => {
    const { stdin, lastFrame, stop } = app();
    await tick();
    stdin.write("j"); // → #2, which has an agent
    await tick();
    stdin.write("x");
    await tick();
    expect(lastFrame()).toContain("Stop #2's agent?");
    stdin.write("n");
    await tick();
    expect(stop).not.toHaveBeenCalled();
    expect(lastFrame()).toContain("kept it running");
    stdin.write("x");
    await tick();
    stdin.write("y");
    await tick();
    expect(stop).toHaveBeenCalledWith(2);
    expect(lastFrame()).toContain("stopped #2's agent");
  });

  it("x on a task with no agent says so", async () => {
    const { stdin, lastFrame, stop } = app();
    await tick();
    stdin.write("x");
    await tick();
    expect(stop).not.toHaveBeenCalled();
    expect(lastFrame()).toContain("#1 has no running agent");
  });

  it("q and ctrl+c leave the workspace", async () => {
    const { stdin, detach } = app();
    await tick();
    stdin.write("q");
    await tick();
    stdin.write(KEY.ctrlC);
    await tick();
    expect(detach).toHaveBeenCalledTimes(2);
  });

  it("tab moves focus to the agent pane, or explains when there is none", async () => {
    const focusAgent = vi.fn(() => false);
    const { stdin, lastFrame } = app({ focusAgent });
    await tick();
    stdin.write(KEY.tab);
    await tick();
    expect(focusAgent).toHaveBeenCalled();
    expect(lastFrame()).toContain("no agent in view");
  });

  it("home / end / page down / ctrl+n move the selection", async () => {
    const open = vi.fn();
    const { stdin } = app({ open });
    const openNow = async () => {
      stdin.write("\r");
      await tick();
      return open.mock.lastCall?.[0];
    };
    await tick();
    stdin.write(KEY.end);
    await tick();
    expect(await openNow()).toBe(3);
    stdin.write(KEY.home);
    await tick();
    expect(await openNow()).toBe(1);
    stdin.write(KEY.pageDown);
    await tick();
    expect(await openNow()).toBe(3);
    stdin.write(KEY.home);
    await tick();
    stdin.write(KEY.ctrlN);
    await tick();
    expect(await openNow()).toBe(2);
  });

  it("text fields take ctrl+u / ctrl+w, and ctrl+c cancels like esc", async () => {
    const create = vi.fn(() => 9);
    const { stdin, lastFrame } = app({ create });
    await tick();
    stdin.write("/");
    await tick();
    stdin.write("task 2");
    await tick();
    stdin.write(KEY.ctrlW);
    await tick();
    expect(lastFrame()).toMatch(/\/ task ▏/);
    stdin.write(KEY.ctrlU);
    await tick();
    expect(lastFrame()).toMatch(/\/ ▏/);
    stdin.write(KEY.esc);
    await tick();
    stdin.write("c");
    await tick();
    stdin.write("half-typed");
    await tick();
    stdin.write(KEY.ctrlC);
    await tick();
    expect(lastFrame()).not.toContain("New task");
    expect(create).not.toHaveBeenCalled();
  });

  it("lists the new keys in ? help, only when they work", async () => {
    const full = app();
    await tick();
    full.stdin.write("?");
    await tick();
    for (const k of ["tab →", "^q", "x", "pgup dn", "q"]) expect(full.lastFrame()).toContain(k);
    const bare = render(<App title="t" load={() => rows} open={() => {}} />);
    await tick();
    bare.stdin.write("?");
    await tick();
    expect(bare.lastFrame()).not.toContain("^q");
    expect(bare.lastFrame()).not.toContain("stop its agent");
  });
});

describe("workspace keys and stopping agents (real tmux)", () => {
  const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  let env: Record<string, string>;
  const tmux = (...args: string[]) =>
    execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
  const ctrlQ = () =>
    tmux("list-keys", "-T", "root")
      .split("\n")
      .filter((l) => /\sC-q\s/.test(l));

  beforeEach(() => {
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    env = {
      TAM_TMUX_SOCKET: socket,
      TAM_AGENT_CMD: `FAKE_OUT=/dev/null ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
    };
  });
  afterEach(() => {
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    repo.cleanup();
  });

  it("binds ctrl+q to the sidebar, only inside tam workspaces, once", () => {
    expect(runTam(repo.dir, ["ui", "--no-attach"], env).code).toBe(0);
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const lines = ctrlQ();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("@tam_workspace");
    expect(lines[0]).toContain("send-keys C-q"); // passes through outside tam
    expect(tmux("show-options", "-v", "-t", `=${workspaceName(repo.dir)}:`, "@tam_workspace")).toBe(
      "1",
    );
  });

  it("ctrl+q's command parses and moves focus to the sidebar", () => {
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const name = workspaceName(repo.dir);
    tmux("select-pane", "-t", `=${name}:main.{right}`);
    // run it the way the binding does (if-shell parses the string when the key is pressed)
    tmux("if-shell", "-F", "-t", `=${name}:main.{right}`, "#{@tam_workspace}", BACK_COMMAND, "");
    const active = tmux("list-panes", "-t", `=${name}:main`, "-F", "#{pane_active} #{pane_left}");
    expect(active.split("\n")).toContain("1 0");
  });

  it("repairs an older tam ctrl+q binding", () => {
    tmux("new-session", "-d", "-s", "old");
    tmux("bind-key", "-n", "C-q", "if-shell", "-F", "#{@tam_workspace}", "broken", "send-keys C-q");
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const lines = ctrlQ();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("select-pane");
  });

  it("leaves a ctrl+q binding of your own alone", () => {
    tmux("new-session", "-d", "-s", "mine");
    tmux("bind-key", "-n", "C-q", "display-message", "mine");
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const lines = ctrlQ();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("display-message");
  });

  it("tandem stop kills the agent's pane and keeps the task open", () => {
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "t"]);
    expect(runTam(repo.dir, ["start", "1"], env).code).toBe(0);
    const pane = tamJson(repo.dir, ["task", "show", "1"]).data.session?.tmuxPane as string;
    expect(tmux("list-panes", "-a", "-F", "#{pane_id}")).toContain(pane);

    const r = runTam(repo.dir, ["stop", "1"], env);
    expect(r.stdout).toContain("Stopped #1's agent");
    expect(tmux("list-panes", "-a", "-F", "#{pane_id}")).not.toContain(pane);
    const t = tamJson(repo.dir, ["task", "show", "1"]).data;
    expect(t.lifecycle).toBe("open");
    expect(t.session ?? null).toBeNull();
    expect(runTam(repo.dir, ["stop", "1"], env).stdout).toContain("no running agent");
  });

  it("opening the workspace puts focus back on the sidebar", () => {
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const name = workspaceName(repo.dir);
    tmux("select-pane", "-t", `=${name}:main.{right}`); // e.g. left on the agent last time
    const active = () =>
      tmux("list-panes", "-t", `=${name}:main`, "-F", "#{pane_active} #{pane_left}")
        .split("\n")
        .find((l) => l.startsWith("1 "));
    expect(active()).not.toBe("1 0");
    vi.stubEnv("TAM_TMUX_SOCKET", socket);
    try {
      focusSidebar(name);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(active()).toBe("1 0");
  });

  it("tandem done --force closes the agent's pane too", () => {
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "t"]);
    runTam(repo.dir, ["start", "1"], env);
    const pane = tamJson(repo.dir, ["task", "show", "1"]).data.session?.tmuxPane as string;
    expect(runTam(repo.dir, ["done", "1", "--force"], env).code).toBe(0);
    expect(tmux("list-panes", "-a", "-F", "#{pane_id}")).not.toContain(pane);
  });
});
