import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  getTaskHistory,
  historyEntries,
  openDb,
  otherAgentLaunch,
  saveCheckpoint,
  setTaskAgent,
  shQuote,
} from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

async function waitFor<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("otherAgentLaunch", () => {
  const db = openDb(":memory:");
  const task = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Parser" });
  const input = {
    task,
    brief: "# tandem task #1: Parser",
    env: { TAM_DB: '/x "y"/tam.db', TAM_TASK_ID: "1", TAM_SESSION_ID: "s" },
    mcp: { command: "/usr/bin/node", args: ["/t/bin/tam.mjs", "mcp"] },
  };

  it("gives Codex the tam MCP server through -c overrides and the brief as its prompt", () => {
    const { args, hooks } = otherAgentLaunch("codex", input);
    expect(hooks).toBe(false);
    expect(args.slice(0, 6)).toEqual([
      "-c",
      'mcp_servers.tandem.command="/usr/bin/node"',
      "-c",
      'mcp_servers.tandem.args=["/t/bin/tam.mjs","mcp"]',
      "-c",
      'mcp_servers.tandem.env={TAM_DB="/x \\"y\\"/tam.db",TAM_TASK_ID="1",TAM_SESSION_ID="s"}',
    ]);
    expect(args[6]).toMatch(
      /^# tandem task #1: Parser\n\n---\n.*save_checkpoint.*\n\nContinue this task/s,
    );
  });

  it("starts Gemini CLI interactively with the brief", () => {
    const { args } = otherAgentLaunch("gemini", { ...input, initialPrompt: "Go." });
    expect(args[0]).toBe("-i");
    expect(args[1]).toContain("Tandem records your commits");
    expect(args[1]?.endsWith("Go.")).toBe(true);
  });

  it("rejects unknown agents", () => {
    expect(() => setTaskAgent(db, task.id, "cursor")).toThrow(/unknown agent/);
  });
});

describe("tandem open --agent", () => {
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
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

  it("switches the task to Codex, which starts from the saved brief", async () => {
    tamJson(repo.dir, ["goal", "new", "g"]);
    tamJson(repo.dir, ["new", "Parser"]);
    const db = openDb(join(repo.dir, ".git", "tam", "tam.db"));
    saveCheckpoint(db, { taskId: 1, nextSteps: ["handle unicode"] });
    db.close();
    const out = join(repo.root, "fake.json");
    const env = {
      TAM_TMUX_SOCKET: socket,
      TAM_AGENT_CMD: `FAKE_OUT=${shQuote(out)} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
    };
    const r = runTam(repo.dir, ["--json", "open", "1", "--background", "--agent", "codex"], env);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).session).toMatchObject({ agent: "codex", status: "working" });

    const fake = await waitFor(() => existsSync(out) && JSON.parse(readFileSync(out, "utf8")));
    expect(fake.argv[0]).toBe("-c");
    expect(fake.argv.at(-1)).toContain("handle unicode");
    expect(fake.argv).not.toContain("--session-id");

    const show = tamJson(repo.dir, ["show", "1"]);
    expect(show.data.agent).toBe("codex");
    // can't switch while it runs
    const again = runTam(
      repo.dir,
      ["--json", "open", "1", "--background", "--agent", "gemini"],
      env,
    );
    expect(JSON.parse(again.stdout).error.code).toBe("CONFLICT");

    const db2 = openDb(join(repo.dir, ".git", "tam", "tam.db"));
    expect(historyEntries(getTaskHistory(db2, 1)).map((e) => e.text)).toContain(
      "session 1 started (codex)",
    );
    db2.close();
  });
});
