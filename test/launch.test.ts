import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookSettings, shQuote, workspaceName } from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");

async function waitFor<T>(fn: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

let repo: ReturnType<typeof tempRepo>;
let socket: string;
const env = (extra: string) => ({
  TAM_TMUX_SOCKET: socket,
  TAM_AGENT_CMD: `${extra} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
});

beforeEach(() => {
  repo = tempRepo();
  socket = `tam-test-${process.pid}-${Date.now()}`;
  runTam(repo.dir, ["goal", "add", "g"]);
  runTam(repo.dir, ["task", "add", "Login page"]);
});
afterEach(() => {
  try {
    execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
  } catch {}
  repo.cleanup();
});

describe("tandem start", () => {
  it("launches the agent in a hidden tmux window with per-launch config", async () => {
    const out = join(repo.root, "fake.json");
    const r = runTam(repo.dir, ["--json", "start", "1"], env(`FAKE_OUT=${shQuote(out)}`));
    expect(r.code).toBe(0);
    const res = JSON.parse(r.stdout);
    expect(res.paneId).toMatch(/^%\d+$/);
    expect(res.tmuxSession).toBe(workspaceName(repo.dir));

    const fake = await waitFor(() => existsSync(out) && JSON.parse(readFileSync(out, "utf8")));
    const argv: string[] = fake.argv;
    expect(argv[argv.indexOf("--session-id") + 1]).toBe(res.session.claudeSessionId);
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe("mcp__tandem");
    expect(argv.join(" ")).toContain("tandem task #1");
    expect(fake.env).toMatchObject({ TAM_TASK_ID: "1", TAM_SESSION_ID: res.session.id });
    expect(fake.env.TAM_DB).toBe(join(repo.dir, ".git", "tam", "tam.db"));
    expect(fake.cwd).toBe(repo.dir);

    const settings = JSON.parse(
      readFileSync(argv[argv.indexOf("--settings") + 1] as string, "utf8"),
    );
    expect(settings).toEqual(hookSettings());
    expect(settings.hooks.Stop[0].hooks[0].command).toMatch(/tam\.mjs hook Stop$/);
    const mcp = JSON.parse(readFileSync(argv[argv.indexOf("--mcp-config") + 1] as string, "utf8"));
    expect(mcp.mcpServers.tandem.args.at(-1)).toBe("mcp");
    // Tandem's skills come in as a session-only plugin (/tandem:plan etc.)
    const plugin = argv[argv.indexOf("--plugin-dir") + 1] as string;
    expect(plugin).toBe(join(repo.dir, ".git", "tam", "plugin"));
    expect(existsSync(join(plugin, "skills", "plan", "SKILL.md"))).toBe(true);
    // skill reports under .tam/ never show up as changes in the main checkout
    const exclude = readFileSync(join(repo.dir, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((l) => l === "/.tam/")).toHaveLength(1);

    // the pane is live and recorded; a second start is refused
    expect(tamJson(repo.dir, ["task", "show", "1"]).data.session).toMatchObject({
      status: "starting",
      tmuxPane: res.paneId,
    });
    const again = runTam(repo.dir, ["--json", "start", "1"], env(`FAKE_OUT=${shQuote(out)}`));
    expect(again.code).toBe(1);
    expect(JSON.parse(again.stdout).error.code).toBe("CONFLICT");
  });

  it("marks the session stopped when the agent process exits", async () => {
    const out = join(repo.root, "fake.json");
    const r = runTam(
      repo.dir,
      ["--json", "start", "1"],
      env(`FAKE_EXIT=3 FAKE_OUT=${shQuote(out)}`),
    );
    expect(r.code).toBe(0);
    const s = await waitFor(() => {
      const [x] = tamJson(repo.dir, ["session", "list", "--all"]).data;
      return x?.status === "stopped" ? x : undefined;
    });
    expect(s.exitReason).toBe("process exited (code 3)");
    // the task can be started again
    expect(runTam(repo.dir, ["start", "1"], env(`FAKE_OUT=${shQuote(out)}`)).code).toBe(0);
  });

  it("records a launch failure and frees the task", () => {
    const r = runTam(repo.dir, ["--json", "start", "1"], {
      TAM_TMUX_SOCKET: socket,
      TAM_TMUX_BIN: "/nonexistent/tmux",
      TAM_AGENT_CMD: "true",
    });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error.message).toMatch(/tmux is not installed/);
    const [s] = tamJson(repo.dir, ["session", "list", "--all"]).data;
    expect(s).toMatchObject({ status: "stopped" });
    expect(s.exitReason).toMatch(/^launch failed/);
  });
});
