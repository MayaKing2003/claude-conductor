// Regressions found by /find-bugs (2026-12-09): each case failed before its fix.
import { execFileSync } from "node:child_process";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openRepoDb,
  recordSessionStatus,
  setSessionPane,
  shQuote,
  startSession,
} from "../src/core";
import { App, moveBy, scrollTop } from "../src/sidebar/App";
import type { Row } from "../src/sidebar/model";
import { runTam, tempRepo } from "./helpers";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo();
  runTam(repo.dir, ["goal", "new", "g"]);
  runTam(repo.dir, ["new", "t"]);
});
afterEach(() => repo.cleanup());

describe("findbugs: CLI arguments", () => {
  it("subcommands still reject extra arguments (as before the default `tam` action)", () => {
    const r = runTam(repo.dir, ["show", "1", "extra"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("too many arguments");
  });

  it("plain `tam` with an unknown word is an error, with a suggestion", () => {
    const r = runTam(repo.dir, ["lsit"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown command 'lsit'");
    expect(r.stderr).toContain("(Did you mean list?)");
  });

  it("`tam help` and `tam help <command>` work", () => {
    const top = runTam(repo.dir, ["help"]);
    expect(top.code).toBe(0);
    expect(top.stdout).toContain("Everyday:");
    const one = runTam(repo.dir, ["help", "open"]);
    expect(one.code).toBe(0);
    expect(one.stdout).toContain("Usage: tandem open [options] <task>");
  });

  it("`tandem task --help` only names commands that exist under `task`", () => {
    const help = runTam(repo.dir, ["task", "--help"]).stdout;
    const described = help.match(/long forms ([^)]*)\)/)?.[1] ?? "";
    for (const name of described.split(/,\s*/)) {
      expect(help).toMatch(new RegExp(`^ {2}(\\S+\\|)?${name}\\b`, "m"));
    }
  });

  it("`tandem sessions` uses the same words as everything else", () => {
    const db = openRepoDb(repo.dir);
    const s = startSession(db, { taskId: 1, cwd: repo.dir });
    recordSessionStatus(db, s.id, "waiting");
    db.close();
    const out = runTam(repo.dir, ["sessions"]).stdout;
    expect(out).toMatch(/^! needs you +#1 t/m);
    expect(out).not.toContain("waiting");
  });
});

describe("findbugs: tandem open --background with a stale session", () => {
  it("does not claim an agent is running when the tmux server is gone", () => {
    // A session left 'working' in the DB (e.g. after a reboot), pane on a dead server.
    const db = openRepoDb(repo.dir);
    const s = startSession(db, { taskId: 1, cwd: repo.dir });
    setSessionPane(db, s.id, "%999");
    recordSessionStatus(db, s.id, "working");
    db.close();
    const socket = `tam-findbugs-none-${process.pid}`; // no server on this socket
    const fake = `${shQuote(process.execPath)} -e ""`;
    const r = runTam(repo.dir, ["open", "1", "--background"], {
      TAM_TMUX_SOCKET: socket,
      TAM_AGENT_CMD: fake,
    });
    try {
      expect(r.stdout).not.toContain("already has an agent running");
    } finally {
      runTam(repo.dir, ["session", "exited", s.id]);
      try {
        execFileSync("tmux", ["-L", socket, "kill-server"], {
          stdio: "ignore",
        });
      } catch {}
    }
  });
});

describe("findbugs: sidebar in a short pane", () => {
  const row = (id: number): Row =>
    ({
      kind: "task",
      key: `t${id}`,
      depth: 0,
      guide: "",
      status: null,
      sessionId: null,
      task: { id, title: `task ${id}`, lifecycle: "open", branch: null },
      nextStep: null,
      sessionCount: 0,
      since: null,
      checkpointAt: null,
      verdict: null,
      unseen: 0,
      waitsFor: [],
      readyToLand: false,
      unreadHandoffs: 0,
    }) as unknown as Row;
  const rows: Row[] = [
    { kind: "goal", key: "g1", goalId: 1, title: "g", done: 0, total: 14 },
    ...Array.from({ length: 14 }, (_, i) => row(i + 1)),
  ];

  it("never drops rows from the middle of the list (only the end may be cut)", () => {
    const f =
      render(<App title="t" load={() => rows} open={() => {}} height={23} />).lastFrame() ?? "";
    // list rows only (cards are drawn with │ borders)
    const listLines = f.split("\n").filter((l) => !l.startsWith("│"));
    const listed = listLines.flatMap((l) =>
      [...l.matchAll(/#(\d+) task/g)].map((m) => Number(m[1])),
    );
    expect(listed.length).toBeGreaterThan(3);
    // whatever is visible is a contiguous run starting at #1: only the end is cut
    expect(listed).toEqual(listed.map((_, i) => i + 1));
  });

  it("scrolls back up to the selection and its goal header", () => {
    const space = 6;
    // selecting the last task scrolls down; selecting the first goes back to the goal row
    const down = scrollTop(rows, rows.length - 1, 0, space);
    expect(down).toBeGreaterThan(0);
    expect(scrollTop(rows, 1, down, space)).toBe(0);
    expect(scrollTop(rows, 5, 0, 100)).toBe(0); // everything fits: no scrolling
  });

  it("keeps the selected task visible after moving down", async () => {
    const { stdin, lastFrame } = render(
      <App title="t" load={() => rows} open={() => {}} height={23} />,
    );
    for (let i = 0; i < 13; i++) {
      stdin.write("j");
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 30));
    const f = lastFrame() ?? "";
    // #14 is selected: it must appear in the list, not only in the detail card
    expect(f.match(/#14 task 14/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});

describe("findbugs: detail card durations", () => {
  it("doesn't present session age as time spent idle", () => {
    const started = new Date(Date.now() - 60 * 60_000).toISOString(); // started 1h ago
    const r = {
      kind: "task",
      key: "t1",
      depth: 0,
      guide: "",
      status: "idle",
      sessionId: "s1",
      task: { id: 1, title: "t", lifecycle: "open", branch: null },
      nextStep: null,
      sessionCount: 1,
      since: started,
      checkpointAt: null,
      verdict: null,
      unseen: 0,
      waitsFor: [],
      readyToLand: false,
      unreadHandoffs: 0,
    } as unknown as Row;
    // There's no record of when it became idle, so the card says how long the agent has run.
    const f = render(<App title="t" load={() => [r]} open={() => {}} />).lastFrame() ?? "";
    expect(f).not.toContain("idle for 1h");
    expect(f).toContain("○ idle · up 1h");
  });
});

describe("findbugs: keys that arrive together", () => {
  it("counts every j/k in a burst", () => {
    expect(moveBy("jjj", {})).toBe(3);
    expect(moveBy("jjk", {})).toBe(1);
    expect(moveBy("k", {})).toBe(-1);
    expect(moveBy("", { downArrow: true })).toBe(1);
    expect(moveBy("ja", {})).toBe(0);
    expect(moveBy("a", {})).toBe(0);
  });

  it("moves the selection once per key when several arrive in one read", async () => {
    const rows: Row[] = [
      { kind: "goal", key: "g", goalId: 1, title: "g", done: 0, total: 5 },
      ...[1, 2, 3, 4, 5].map(
        (id) =>
          ({
            kind: "task",
            key: `t${id}`,
            depth: 0,
            guide: "",
            status: null,
            sessionId: null,
            task: { id, title: `task ${id}`, lifecycle: "open", branch: null },
            nextStep: null,
            sessionCount: 0,
            since: null,
            checkpointAt: null,
            verdict: null,
            unseen: 0,
            waitsFor: [],
            readyToLand: false,
            unreadHandoffs: 0,
          }) as unknown as Row,
      ),
    ];
    const open = vi.fn();
    const { stdin } = render(<App title="t" load={() => rows} open={open} />);
    await new Promise((r) => setTimeout(r, 30));
    stdin.write("jj"); // #1 → #3
    await new Promise((r) => setTimeout(r, 30));
    stdin.write("\u001B[B\u001B[B"); // two down arrows in one read
    await new Promise((r) => setTimeout(r, 30));
    stdin.write("\r");
    await new Promise((r) => setTimeout(r, 30));
    expect(open).toHaveBeenCalledWith(5);
  });

  it("Enter right after moving opens the task just selected", async () => {
    const rows: Row[] = [1, 2, 3].map(
      (id) =>
        ({
          kind: "task",
          key: `t${id}`,
          depth: 0,
          guide: "",
          status: null,
          sessionId: null,
          task: { id, title: `task ${id}`, lifecycle: "open", branch: null },
          nextStep: null,
          sessionCount: 0,
          since: null,
          checkpointAt: null,
          verdict: null,
          unseen: 0,
          waitsFor: [],
          readyToLand: false,
          unreadHandoffs: 0,
        }) as unknown as Row,
    );
    const open = vi.fn();
    const { stdin } = render(<App title="t" load={() => rows} open={open} />);
    await new Promise((r) => setTimeout(r, 30));
    stdin.write("\u001B[B\u001B[B\r"); // down, down, Enter in one read
    await new Promise((r) => setTimeout(r, 30));
    expect(open).toHaveBeenCalledWith(3);
  });
});
