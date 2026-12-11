import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTask,
  createWorktree,
  getLink,
  openRepoDb,
  saveCheckpoint,
  shQuote,
} from "../src/core";
import { git, runTam, tempRepo } from "./helpers";

const FAKE_GH = join(import.meta.dirname, "fixtures", "fake-gh.mjs");
const ISSUES = [
  {
    number: 12,
    title: "Login fails on Safari",
    body: "Steps: open /login",
    url: "https://github.com/o/r/issues/12",
  },
  { number: 13, title: "Add dark mode", body: "", url: "https://github.com/o/r/issues/13" },
];

describe("tracker bridge", () => {
  let repo: ReturnType<typeof tempRepo>;
  let log: string;
  let env: Record<string, string>;
  beforeEach(() => {
    repo = tempRepo();
    log = join(repo.root, "gh.log");
    env = {
      NO_COLOR: "1",
      FAKE_GH_LOG: log,
      FAKE_GH_ISSUES: JSON.stringify(ISSUES),
      TAM_GH_CMD: `${shQuote(process.execPath)} ${shQuote(FAKE_GH)}`,
    };
  });
  afterEach(() => repo.cleanup());
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { args: string[]; stdin: string });

  it("imports each open issue once, as a linked task", () => {
    const r = runTam(repo.dir, ["import", "gh", "--label", "bug"], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      "Created task #1: Login fails on Safari\nCreated task #2: Add dark mode\n",
    );
    expect(calls()[0]?.args).toEqual([
      "issue",
      "list",
      "--state",
      "open",
      "--json",
      "number,title,body,url",
      "--limit",
      "30",
      "--label",
      "bug",
    ]);
    expect(runTam(repo.dir, ["import", "gh"], env).stdout).toBe("2 already imported\n");

    const show = JSON.parse(runTam(repo.dir, ["--json", "show", "1"], env).stdout);
    expect(show.instructions).toBe(
      "From GitHub issue #12: https://github.com/o/r/issues/12\n\nSteps: open /login",
    );
    const db = openRepoDb(repo.dir);
    expect(getLink(db, 1, "issue")).toBe("https://github.com/o/r/issues/12");
    db.close();
  });

  it("posts the recap on the linked issue", () => {
    runTam(repo.dir, ["import", "gh"], env);
    const db = openRepoDb(repo.dir);
    saveCheckpoint(db, { taskId: 1, completed: ["fixed the cookie flag"] });
    db.close();
    const r = runTam(repo.dir, ["recap", "1", "--post"], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Posted the recap on https:\/\/github.com\/o\/r\/issues\/12/);
    const post = calls().at(-1);
    expect(post?.args).toEqual([
      "issue",
      "comment",
      "https://github.com/o/r/issues/12",
      "--body-file",
      "-",
    ]);
    expect(post?.stdin).toContain("- fixed the cookie flag");
    runTam(repo.dir, ["new", "Local only"], env);
    const unlinked = JSON.parse(runTam(repo.dir, ["--json", "recap", "3", "--post"], env).stdout);
    expect(unlinked.error.code).toBe("NOT_FOUND");
  });

  it("pushes a subtask's branch and opens a PR whose body is the recap", () => {
    const origin = join(repo.root, "origin.git");
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git(repo.dir, "remote", "add", "origin", origin);
    const db = openRepoDb(repo.dir);
    runTam(repo.dir, ["import", "gh"], env);
    const child = createTask(db, { goalId: 1, title: "Cookie fix", parentTaskId: 1 }).id;
    const wt = createWorktree(db, child, { parentCwd: repo.dir }).path;
    saveCheckpoint(db, { taskId: child, completed: ["set SameSite=None"] });
    db.close();
    git(
      wt,
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "fix",
    );

    const dry = runTam(repo.dir, ["pr", String(child), "--dry-run"], env);
    expect(dry.stdout).toMatch(
      /^Cookie fix {2}tandem\/3-cookie-fix → default branch\n\n## Cookie fix/,
    );

    const r = runTam(repo.dir, ["pr", String(child)], env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("Opened https://github.com/o/r/pull/9\n");
    expect(git(origin, "rev-parse", "tandem/3-cookie-fix")).toBe(git(wt, "rev-parse", "HEAD"));
    const pr = calls().at(-1);
    expect(pr?.args.slice(0, 6)).toEqual([
      "pr",
      "create",
      "--head",
      "tandem/3-cookie-fix",
      "--title",
      "Cookie fix",
    ]);
    expect(pr?.stdin).toContain("- set SameSite=None");
    expect(
      JSON.parse(runTam(repo.dir, ["--json", "pr", String(child)], env).stdout).error.code,
    ).toBe("CONFLICT");
  });
});
