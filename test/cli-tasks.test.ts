import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTam, tamJson, tempRepo } from "./helpers";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo();
});
afterEach(() => repo.cleanup());

describe("tandem goal / task / list", () => {
  it("creates goals and tasks and lists them as a tree", () => {
    expect(runTam(repo.dir, ["goal", "add", "Ship OAuth"]).stdout).toMatch(/Created goal 1/);
    // only one goal → --goal is optional
    expect(runTam(repo.dir, ["task", "add", "Login page", "-i", "build the form"]).code).toBe(0);
    expect(runTam(repo.dir, ["task", "add", "Write tests", "--parent", "1"]).code).toBe(0);

    const out = runTam(repo.dir, ["list"]).stdout;
    expect(out).toContain("Ship OAuth  goal 1 · 0/2 done");
    expect(out).toMatch(/^ {2}#1 {2}Login page {2}· no agent$/m);
    expect(out).toMatch(/^ {2}└─ #2 {2}Write tests/m);
    expect(out).not.toContain("\x1b["); // no color when piped

    const { code, data } = tamJson(repo.dir, ["task", "show", "2"]);
    expect(code).toBe(0);
    expect(data).toMatchObject({ id: 2, parentTaskId: 1, goalId: 1, session: null });
  });

  it("needs --goal when several goals exist", () => {
    runTam(repo.dir, ["goal", "add", "a"]);
    runTam(repo.dir, ["goal", "add", "b"]);
    const r = runTam(repo.dir, ["task", "add", "x"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("error [INVALID_INPUT]: 2 goals exist");
    expect(r.stderr).toContain("hint: pass --goal <id>");
    expect(runTam(repo.dir, ["task", "add", "x", "--goal", "2"]).code).toBe(0);
  });

  it("closes, archives, reopens and deletes; list hides non-open unless --all", () => {
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "a"]);
    runTam(repo.dir, ["task", "add", "b"]);
    expect(runTam(repo.dir, ["task", "close", "1"]).stdout).toContain("Task #1 closed");
    expect(runTam(repo.dir, ["task", "archive", "2"]).code).toBe(0);
    expect(tamJson(repo.dir, ["list"]).data.tasks).toEqual([]);
    expect(tamJson(repo.dir, ["list", "--all"]).data.tasks).toHaveLength(2);
    expect(tamJson(repo.dir, ["task", "reopen", "1"]).data.lifecycle).toBe("open");
    expect(tamJson(repo.dir, ["task", "delete", "2"]).data).toEqual({ deleted: 2 });
    expect(tamJson(repo.dir, ["list", "--all"]).data.tasks.map((t: any) => t.id)).toEqual([1]);
  });

  it("reports errors as {code, message, hint} with --json and exits 1", () => {
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "p"]);
    runTam(repo.dir, ["task", "add", "c", "-p", "1"]);
    const del = tamJson(repo.dir, ["task", "delete", "1"]);
    expect(del.code).toBe(1);
    expect(del.data.error).toMatchObject({ code: "HAS_CHILDREN", hint: expect.any(String) });
    expect(tamJson(repo.dir, ["task", "show", "99"]).data.error.code).toBe("NOT_FOUND");
    expect(tamJson(repo.dir, ["task", "show", "abc"]).data.error.code).toBe("INVALID_INPUT");
    expect(tamJson(repo.dir, ["goal", "add", "  "]).data.error.code).toBe("INVALID_INPUT");
  });

  it("fails clearly outside a git repo", () => {
    const r = runTam(repo.root, ["list"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("error [NOT_A_REPO]");
  });
});
