// `tandem demo` builds four save points of a sample project.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core";
import { buildDemo } from "../src/demo/build";
import { inboxQueue, loadRows } from "../src/sidebar/model";
import { runTam } from "./helpers";

let dir: string;
let socket: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tam-demo-"));
  socket = `tam-test-${process.pid}-${Date.now()}`;
  vi.stubEnv("TAM_TMUX_SOCKET", socket);
});
afterEach(() => {
  vi.unstubAllEnvs();
  try {
    execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const dbOf = (path: string) => openDb(join(path, ".git", "tam", "tam.db"));

describe("tandem demo", () => {
  it("builds just-started, halfway and finished projects", () => {
    const [start, half, done] = buildDemo({ dir });
    const s = dbOf(start?.path as string);
    expect(loadRows(s).filter((r) => r.kind === "task")).toHaveLength(4);
    s.close();

    const h = dbOf(half?.path as string);
    const reasons = inboxQueue(loadRows(h)).map((i) => `${i.reason} #${i.row.task.id}`);
    expect(reasons).toEqual(["needs-you #2", "checks-fail #5", "land #7", "news #3"]);
    const rows = loadRows(h);
    const row = (id: number) => rows.find((r) => r.kind === "task" && r.task.id === id);
    expect(row(3)).toMatchObject({ status: "working" });
    expect(row(4)).toMatchObject({ waitsFor: [3] });
    // the halfway extras: a flow partway, a subtask waiting its turn, a rolled-over session
    expect(row(8)).toMatchObject({ flow: { line: "plan ✓ write ● test · deploy ·" } });
    expect(row(10)).toMatchObject({ writeWait: expect.stringContaining("searchRecipes") });
    expect(row(5)).toMatchObject({ step: { skill: "test", status: "blocked" } });
    expect(h.prepare("SELECT count(*) AS n FROM sessions WHERE rollover = 'done'").get()).toEqual({
      n: 1,
    });
    // backdated: the build takes seconds, the story hours
    const first = h.prepare("SELECT min(created_at) AS t FROM tasks").get() as { t: string };
    expect(Date.now() - Date.parse(first.t)).toBeGreaterThan(2 * 3600_000);
    h.close();

    const d = dbOf(done?.path as string);
    const open = loadRows(d, { all: true }).filter(
      (r) => r.kind === "task" && r.task.lifecycle === "open",
    );
    expect(open).toHaveLength(0);
    // every task's latest re-run passed (#5's failure was fixed)
    const latest = d
      .prepare(
        "SELECT verdict FROM verifications v WHERE id = (SELECT max(id) FROM verifications WHERE task_id = v.task_id)",
      )
      .all() as { verdict: string }[];
    expect(latest.length).toBeGreaterThan(3);
    expect(latest.every((v) => v.verdict === "verified")).toBe(true);
    d.close();
    expect(execFileSync("node", ["--test"], { cwd: done?.path, encoding: "utf8" })).toMatch(
      /pass \d+/,
    );
  }, 60_000); // builds three git repos with real history; slow when the suite runs in parallel

  it("takes one task through every skill in the all-skills project", () => {
    const [all] = buildDemo({ dir, stages: [4], agents: false });
    const path = all?.path as string;
    const db = dbOf(path);
    const steps = db
      .prepare("SELECT skill, status, output FROM steps WHERE task_id = 8 ORDER BY id")
      .all();
    expect(steps).toEqual([
      { skill: "plan", status: "done", output: "plans/import.md" },
      { skill: "write", status: "done", output: null },
      { skill: "test", status: "done", output: null },
      { skill: "deploy", status: "done", output: null },
    ]);
    expect(db.prepare("SELECT status FROM flow_runs WHERE task_id = 8").get()).toEqual({
      status: "done",
    });
    db.close();
    const git = (...a: string[]) => execFileSync("git", a, { cwd: path, encoding: "utf8" });
    expect(git("tag").trim()).toBe("v1.1.0");
    expect(git("ls-remote", "--tags", "origin")).toContain("v1.1.0");
    expect(git("ls-files")).toContain(".tandem/deploy.md");
    execFileSync("node", ["--test"], { cwd: path, stdio: "ignore" }); // the merged code passes
  });

  it("the rehearsal script shows every core feature", () => {
    const [, half, done] = buildDemo({ dir });
    const tam = (path: string, ...args: string[]) => {
      const r = runTam(path, args, { TAM_TMUX_SOCKET: socket, NO_COLOR: "1" });
      return r.stdout + r.stderr;
    };
    const h = half?.path as string;
    // Core 1: tasks under goals, with who needs you
    expect(tam(h, "list")).toMatch(/#7 +Write search tests +⇡ ready to land/);
    expect(tam(h, "inbox")).toMatch(
      /#2 .*needs you[\s\S]*#5 .*checks fail[\s\S]*#7 .*ready to land/,
    );
    // Core 2: the saved record any new session resumes from
    const show = tam(h, "show", "3");
    expect(show).toContain("next rank results by how many ingredients match");
    expect(show).toContain("decided a recipe matches only if it has every term");
    // Core 3: the subtask's result is waiting for the parent, and lands with one command
    expect(show).toContain("result from #7 (completed)");
    expect(tam(h, "history", "3")).toMatch(/handed off to #3: completed/);
    expect(tam(h, "land", "7")).toContain("Ready to land: tandem land 7 --merge");
    expect(tam(h, "land", "7", "--merge")).toMatch(/Landed #7 into main/);
    // claims get checked: #5's checkpoint said its tests passed; they don't
    expect(tam(h, "verify", "5")).toContain("contradicted");

    const d = done?.path as string;
    expect(tam(d, "recap", "3")).toMatch(/### Subtasks[\s\S]*#7 Write search tests/);
    expect(tam(d, "why", "sqlite")).toContain("JSON file over SQLite");
  }, 60_000);

  it("rebuilds its own folders but refuses to delete anything else", () => {
    buildDemo({ dir, stages: [1], agents: false });
    expect(() => buildDemo({ dir, stages: [1], agents: false })).not.toThrow();
    const other = join(dir, "2-halfway");
    mkdirSync(other);
    writeFileSync(join(other, "keep.txt"), "mine");
    expect(() => buildDemo({ dir, stages: [2], agents: false })).toThrow(
      /wasn't made by tandem demo/,
    );
  });
});
