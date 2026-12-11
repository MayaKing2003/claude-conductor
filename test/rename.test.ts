// The rename from tam to Tandem: both commands work, and projects from before keep working.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGoal,
  createTask,
  createWorktree,
  ensureSession,
  getTask,
  landTask,
  openRepoDb,
  resolveDbPath,
  setTaskWorktree,
  submitHandoff,
  workspaceName,
} from "../src/core";
import { git, tempRepo } from "./helpers";

const pkg = JSON.parse(
  execFileSync("cat", [join(import.meta.dirname, "..", "package.json")], { encoding: "utf8" }),
);

describe("rename to Tandem", () => {
  it("installs both `tandem` and the old `tam` command", () => {
    expect(pkg.bin).toEqual({ tandem: "bin/tam.mjs", tam: "bin/tam.mjs" });
  });

  describe("an existing tmux workspace", () => {
    const socket = `tam-test-${process.pid}-${Date.now()}`;
    const tmux = (...args: string[]) =>
      execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
    afterEach(() => {
      vi.unstubAllEnvs();
      try {
        tmux("kill-server");
      } catch {}
    });

    it("is renamed from tam-… to tandem-… with its panes, not replaced", () => {
      vi.stubEnv("TAM_TMUX_SOCKET", socket);
      const name = workspaceName("/somewhere/project");
      expect(name).toMatch(/^tandem-project-[0-9a-f]{6}$/);
      const old = name.replace(/^tandem-/, "tam-");
      tmux("new-session", "-d", "-s", old, "-n", "main");
      const pane = tmux("list-panes", "-t", `=${old}`, "-F", "#{pane_id}");

      ensureSession(name, "/");
      expect(tmux("list-sessions", "-F", "#S").split("\n")).toEqual([name]);
      expect(tmux("list-panes", "-t", `=${name}`, "-F", "#{pane_id}")).toBe(pane);
    });
  });

  it("still lands a subtask whose branch has the old tam/ prefix", () => {
    const repo = tempRepo();
    try {
      const db = openRepoDb(repo.dir);
      const g = createGoal(db, { title: "g" }).id;
      const parent = createTask(db, { goalId: g, title: "Lang" }).id;
      const child = createTask(db, { goalId: g, title: "Parser", parentTaskId: parent }).id;
      const wt = createWorktree(db, child, { parentCwd: repo.dir });
      // a task created before the rename: its branch is tam/…
      git(wt.path, "branch", "-m", `tam/${child}-parser`);
      setTaskWorktree(db, child, {
        branch: `tam/${child}-parser`,
        worktreePath: wt.path,
        baseRef: wt.baseRef,
      });
      writeFileSync(join(wt.path, "parse.ts"), "export {}\n");
      git(wt.path, "add", ".");
      git(wt.path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "parser");
      submitHandoff(db, { childTaskId: child, outcome: "completed", summary: "done" });

      landTask(db, child, { cwd: repo.dir, dbPath: resolveDbPath(repo.dir) });
      expect(git(repo.dir, "log", "--format=%s", "-1")).toBe("Land #2: Parser");
      expect(git(repo.dir, "ls-files")).toContain("parse.ts");
      expect(getTask(db, child).lifecycle).toBe("closed");
      db.close();
    } finally {
      repo.cleanup();
    }
  });
});
