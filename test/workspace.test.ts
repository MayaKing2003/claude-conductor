import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shQuote, workspaceName } from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
let repo: ReturnType<typeof tempRepo>;
let socket: string;
let env: Record<string, string>;
const tmux = (...args: string[]) =>
  execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
const panes = () =>
  tmux(
    "list-panes",
    "-s",
    "-t",
    `=${workspaceName(repo.dir)}`,
    "-F",
    "#{window_name} #{@tam_role} #{pane_id}",
  )
    .split("\n")
    .map((l) => l.split(" "));
const mainRoles = () =>
  panes()
    .filter(([w]) => w === "main")
    .map(([, r]) => r)
    .sort();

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

describe("tandem ui", () => {
  it("builds main = [sidebar | home] and is idempotent", () => {
    const r = runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(workspaceName(repo.dir));
    expect(mainRoles()).toEqual(["home", "sidebar"]);
    runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(mainRoles()).toEqual(["home", "sidebar"]);
    const sidebar = panes().find(([, r]) => r === "sidebar")?.[2] as string;
    expect(tmux("display", "-p", "-t", sidebar, "#{pane_width}")).toBe("38");
  });

  it("adopts a workspace created by `tandem start` and keeps agents hidden", () => {
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "t"]);
    expect(runTam(repo.dir, ["start", "1"], env).code).toBe(0);
    runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(mainRoles()).toEqual(["home", "sidebar"]);
    expect(
      panes()
        .filter(([, r]) => r === "agent")
        .map(([w]) => w),
    ).toEqual(["a1"]);
  });

  it("repairs the layout after the pane in view exits", () => {
    runTam(repo.dir, ["ui", "--no-attach"], env);
    const home = panes().find(([, r]) => r === "home")?.[2] as string;
    tmux("kill-pane", "-t", home);
    expect(mainRoles()).toEqual(["sidebar"]);
    runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(mainRoles()).toEqual(["home", "sidebar"]);
  });
});

describe("tandem switch", () => {
  const sessionPane = (task: number) =>
    tamJson(repo.dir, ["task", "show", String(task)]).data.session?.tmuxPane as string;
  const inView = () => panes().find(([w, r]) => w === "main" && r !== "sidebar") as string[];
  const windowOf = (pane: string) => tmux("display", "-p", "-t", pane, "#{window_name}");

  beforeEach(() => {
    runTam(repo.dir, ["goal", "add", "g"]);
    for (const t of ["one", "two", "three"]) runTam(repo.dir, ["task", "add", t]);
    runTam(repo.dir, ["start", "1"], env);
    runTam(repo.dir, ["start", "2"], env);
    runTam(repo.dir, ["ui", "--no-attach"], env);
  });

  it("swaps agents into view and parks the previous pane", () => {
    const [p1, p2] = [sessionPane(1), sessionPane(2)];
    expect(runTam(repo.dir, ["switch", "1"], env).code).toBe(0);
    expect(inView()[2]).toBe(p1);
    expect(panes().find(([, r]) => r === "home")?.[0]).toBe("home"); // home parked + renamed
    expect(tmux("display", "-p", "#{pane_id}")).toBe(p1); // focused

    runTam(repo.dir, ["switch", "2"], env);
    expect(inView()[2]).toBe(p2);
    expect(windowOf(p1)).toBe("a1");

    runTam(repo.dir, ["switch", "1"], env);
    expect(inView()[2]).toBe(p1);
    expect(windowOf(p2)).toBe("a2");
    runTam(repo.dir, ["switch", "1"], env); // already in view: no-op
    expect(inView()[2]).toBe(p1);
    expect(mainRoles()).toEqual(["agent", "sidebar"]);
  });

  it("requires a live session unless --start", () => {
    const r = tamJson(repo.dir, ["switch", "3"]);
    expect(r.code).toBe(1);
    expect(r.data.error).toMatchObject({ code: "NOT_FOUND", hint: "open it with `tandem open 3`" });
    const ok = runTam(repo.dir, ["--json", "switch", "3", "--start"], env);
    expect(ok.code).toBe(0);
    expect(inView()[2]).toBe(sessionPane(3));
  });

  it("treats a session whose pane is gone as stopped", () => {
    tmux("kill-pane", "-t", sessionPane(2));
    const r = runTam(repo.dir, ["--json", "switch", "2"], env);
    expect(JSON.parse(r.stdout).error.code).toBe("NOT_FOUND");
    const s = tamJson(repo.dir, ["session", "list", "--all", "--task", "2"]).data[0];
    expect(s).toMatchObject({ status: "stopped" });
  });
});
