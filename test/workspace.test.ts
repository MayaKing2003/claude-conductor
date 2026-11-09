import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shQuote, workspaceName } from "../src/core";
import { runTam, tempRepo } from "./helpers";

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

describe("tam ui", () => {
  it("builds main = [sidebar | home] and is idempotent", () => {
    const r = runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(workspaceName(repo.dir));
    expect(mainRoles()).toEqual(["home", "sidebar"]);
    runTam(repo.dir, ["ui", "--no-attach"], env);
    expect(mainRoles()).toEqual(["home", "sidebar"]);
    const sidebar = panes().find(([, r]) => r === "sidebar")?.[2] as string;
    expect(tmux("display", "-p", "-t", sidebar, "#{pane_width}")).toBe("34");
  });

  it("adopts a workspace created by `tam start` and keeps agents hidden", () => {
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
