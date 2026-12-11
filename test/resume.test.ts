import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, openDb, resolveDbPath, shQuote } from "../src/core";
import { runTam, tamJson, tempRepo } from "./helpers";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
let repo: ReturnType<typeof tempRepo>;
let socket: string;
let out: string;
let env: Record<string, string>;

const fakeArgv = async (): Promise<string[]> => {
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
  const argv = JSON.parse(readFileSync(out, "utf8")).argv as string[];
  rmSync(out);
  return argv;
};
const flag = (argv: string[], f: string) =>
  argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined;
const tmux = (...a: string[]) => execFileSync("tmux", ["-L", socket, ...a], { encoding: "utf8" });

/** Simulate Claude's SessionStart hook reporting where it keeps the transcript. */
function reportTranscript(sessionId: string, transcript: string) {
  runTam(
    repo.root,
    ["hook", "SessionStart"],
    { TAM_DB: resolveDbPath(repo.dir), TAM_SESSION_ID: sessionId },
    JSON.stringify({ source: "startup", transcript_path: transcript }),
  );
}
const stopLive = () => {
  const [s] = tamJson(repo.dir, ["session", "list"]).data;
  tmux("kill-pane", "-t", s.tmuxPane);
  runTam(repo.root, ["session", "exited", s.id], { TAM_DB: resolveDbPath(repo.dir) });
  return s;
};

beforeEach(() => {
  repo = tempRepo();
  socket = `tam-test-${process.pid}-${Date.now()}`;
  out = join(repo.root, "fake.json");
  env = {
    TAM_TMUX_SOCKET: socket,
    TAM_AGENT_CMD: `FAKE_OUT=${shQuote(out)} ${shQuote(process.execPath)} ${shQuote(FAKE)}`,
  };
  runTam(repo.dir, ["goal", "add", "g"]);
  runTam(repo.dir, ["task", "add", "t"]);
});
afterEach(() => {
  try {
    execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
  } catch {}
  repo.cleanup();
});

describe("tandem resume", () => {
  it("continues the last conversation when its transcript exists", async () => {
    runTam(repo.dir, ["start", "1"], env);
    const first = flag(await fakeArgv(), "--session-id");
    const transcript = join(repo.root, "t.jsonl");
    writeFileSync(transcript, "{}\n");
    const s = stopLive();
    reportTranscript(s.id, transcript); // ignored: hooks never update a stopped session
    // a later launch reports it while live
    runTam(repo.dir, ["start", "1"], env);
    await fakeArgv();
    const live = tamJson(repo.dir, ["session", "list"]).data[0];
    reportTranscript(live.id, transcript);
    stopLive();

    const r = runTam(repo.dir, ["resume", "1"], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Continued #1's last conversation");
    const argv = await fakeArgv();
    expect(flag(argv, "--resume")).toBe(live.claudeSessionId);
    expect(argv).not.toContain("--session-id");
    expect(first).not.toBe(live.claudeSessionId);
    // and it is in view
    expect(tmux("list-panes", "-t", "main", "-F", "#{@tam_role}")).toContain("agent");
  });

  it("starts fresh from the brief with --new, or when there is no transcript", async () => {
    runTam(repo.dir, ["start", "1"], env);
    await fakeArgv();
    const s = tamJson(repo.dir, ["session", "list"]).data[0];
    reportTranscript(s.id, join(repo.root, "missing.jsonl")); // never written
    stopLive();
    const r = runTam(repo.dir, ["resume", "1"], env);
    expect(r.stdout).toContain("Started a new agent on #1 from its saved brief");
    expect(await fakeArgv()).toContain("--session-id");
    stopLive();

    writeFileSync(join(repo.root, "missing.jsonl"), "{}\n");
    const n = runTam(repo.dir, ["resume", "1", "--new"], env);
    expect(n.stdout).toContain("from its saved brief");
    expect(await fakeArgv()).toContain("--session-id");
  });

  it("shows the live session instead of launching another", async () => {
    runTam(repo.dir, ["start", "1"], env);
    await fakeArgv();
    const r = runTam(repo.dir, ["resume", "1"], env);
    expect(r.stdout).toContain("already has an agent running");
    const n = runTam(repo.dir, ["--json", "resume", "1", "--new"], env);
    expect(JSON.parse(n.stdout).error.code).toBe("CONFLICT");
  });
});

describe("migration 2", () => {
  it("adds transcript_path to an existing v1 database", () => {
    const path = join(repo.root, "v1.db");
    const v1 = openDb(":memory:"); // sanity: latest has the column
    expect(v1.prepare("SELECT transcript_path FROM sessions").all()).toEqual([]);
    v1.close();
    // build a real v1 file, then reopen with the current code
    const raw = new Database(path);
    raw.exec(MIGRATIONS[0] as string);
    raw.pragma("user_version = 1");
    raw.close();
    const db = openDb(path);
    expect(db.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT transcript_path FROM sessions").all()).toEqual([]);
    db.close();
  });
});
