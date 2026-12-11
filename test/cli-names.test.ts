import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shQuote } from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo();
});
afterEach(() => repo.cleanup());

describe("everyday command names", () => {
  it("new / show / done / goal new, with the old names still working", () => {
    expect(runTam(repo.dir, ["goal", "new", "Ship it"]).stdout).toContain("Created goal 1");
    expect(runTam(repo.dir, ["goal", "add", "Docs"]).code).toBe(0); // old name
    const created = runTam(repo.dir, ["new", "Login page", "-g", "1", "-i", "build it"]);
    expect(created.stdout).toContain("Created task #1: Login page  (start it: tandem open 1)");
    expect(runTam(repo.dir, ["task", "add", "Old way", "-g", "2"]).code).toBe(0);
    expect(runTam(repo.dir, ["new", "Sub", "-p", "1"]).code).toBe(0); // goal from parent

    expect(tamJson(repo.dir, ["show", "3"]).data).toEqual(
      tamJson(repo.dir, ["task", "show", "3"]).data,
    );
    expect(tamJson(repo.dir, ["show", "3"]).data).toMatchObject({ parentTaskId: 1, goalId: 1 });

    expect(runTam(repo.dir, ["done", "2"]).stdout).toContain("Task #2 done");
    expect(tamJson(repo.dir, ["show", "2"]).data.lifecycle).toBe("closed");
    expect(runTam(repo.dir, ["list"]).stdout).toMatch(/#1 {2}Login page {2}· no agent/);
  });

  it("tandem sessions is session list", () => {
    runTam(repo.dir, ["goal", "new", "g"]);
    expect(tamJson(repo.dir, ["sessions", "--all"]).data).toEqual([]);
    expect(tamJson(repo.dir, ["session", "list", "--all"]).data).toEqual([]);
    expect(runTam(repo.dir, ["sessions"]).stdout.trim()).toBe("No sessions.");
  });

  it("help shows the new names, not the old ones, and unknown commands still fail", () => {
    const help = runTam(repo.dir, ["--help"]).stdout;
    const everyday = help.slice(help.indexOf("Everyday:"), help.indexOf("Tasks and goals:"));
    for (const name of ["ui", "new", "list", "open", "show", "history", "recap", "done"]) {
      expect(everyday).toMatch(new RegExp(`^ {2}${name}\\b`, "m"));
    }
    expect(help).toMatch(/^ {2}sessions\b/m);
    for (const old of ["start", "switch", "resume", "session"]) {
      expect(help).not.toMatch(new RegExp(`^ {2}${old}\\b`, "m"));
    }
    const bad = runTam(repo.dir, ["bogus"]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("unknown command 'bogus'");
  });
});

describe("tandem open", () => {
  const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
  let socket: string;
  let out: string;
  let env: Record<string, string>;
  beforeEach(() => {
    socket = `tam-test-${process.pid}-${Date.now()}`;
    out = join(repo.root, "fake.json");
    env = {
      TAM_TMUX_SOCKET: socket,
      TAM_AGENT_CMD: `FAKE_OUT=${shQuote(out)} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
    };
    runTam(repo.dir, ["goal", "new", "g"]);
    runTam(repo.dir, ["new", "t"]);
  });
  afterEach(() => {
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
  });
  const waitForAgent = async () => {
    for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
    return JSON.parse(readFileSync(out, "utf8")).argv as string[];
  };

  it("--background starts an agent without showing it, and doesn't start a second", async () => {
    const r = runTam(repo.dir, ["open", "1", "--background"], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Started a new agent on #1 from its saved brief in the background");
    expect(await waitForAgent()).toContain("--session-id");
    const panes = execFileSync(
      "tmux",
      ["-L", socket, "list-panes", "-a", "-F", "#{window_name} #{@tam_role}"],
      {
        encoding: "utf8",
      },
    );
    expect(panes).toMatch(/^a1 agent$/m); // in its hidden window, not in "main"
    const again = runTam(repo.dir, ["open", "1", "-b"], env);
    expect(again.stdout).toContain("#1 already has an agent running in the background");
    expect(tamJson(repo.dir, ["sessions"]).data).toHaveLength(1);
  });

  it("shows a running agent instead of starting another", async () => {
    runTam(repo.dir, ["open", "1", "-b"], env);
    await waitForAgent();
    const r = runTam(repo.dir, ["open", "1"], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("#1 already has an agent running; showing it");
    const fresh = runTam(repo.dir, ["--json", "open", "1", "--fresh"], env);
    expect(JSON.parse(fresh.stdout).error.code).toBe("CONFLICT");
  });
});
