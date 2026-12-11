import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Bug,
  type BugInput,
  bugLogPath,
  configDir,
  findPatterns,
  logBug,
  MAX_BUGS,
  readBugs,
  readConfig,
  readSettings,
  toggleSetting,
} from "../src/core";
import { runTam, tempRepo } from "./helpers";

const bug = (over: Partial<BugInput> = {}): BugInput => ({
  title: "Lease never released",
  category: "concurrency",
  symptom: "second subtask waits forever",
  rootCause: "src/core/leases.ts:120 released only on land",
  fix: "release on close too",
  attempts: 3,
  missedBy: "write",
  lesson: "Release every lock on every way a task can end.",
  ...over,
});

beforeEach(() => {
  rmSync(configDir(), { recursive: true, force: true });
  mkdirSync(configDir(), { recursive: true });
});
afterEach(() => rmSync(configDir(), { recursive: true, force: true }));

describe("settings", () => {
  it("start with the bug log off, history on, rollover at 75%", () => {
    expect(readSettings()).toEqual({ bugs: false, history: true, rollover: 75 });
  });

  it("toggle flips one and keeps the rest of the config", () => {
    writeFileSync(join(configDir(), "config.json"), JSON.stringify({ disabled: ["deploy"] }));
    expect(toggleSetting("bugs").bugs).toBe(true);
    expect(toggleSetting("bugs").bugs).toBe(false);
    expect(toggleSetting("history").history).toBe(false);
    expect(toggleSetting("rollover").rollover).toBe(false);
    expect(toggleSetting("rollover").rollover).toBe(75); // back on at the default
    expect(toggleSetting("rollover", 60).rollover).toBe(60);
    expect(() => toggleSetting("rollover", 40)).toThrow(/50 to 95/);
    expect(() => toggleSetting("rollover", Number.NaN)).toThrow(/50 to 95/);
    expect(readConfig().disabled).toEqual(["deploy"]);
  });

  it("keeps keys it doesn't know, and reads an empty or null file as the defaults", () => {
    const file = join(configDir(), "config.json");
    writeFileSync(file, JSON.stringify({ editor: "vim" }));
    toggleSetting("bugs");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ editor: "vim", bugs: true });
    for (const text of ["", "  \n", "null"]) {
      writeFileSync(file, text);
      expect(readConfig().rollover).toBe(75);
    }
  });

  it("hooks and tools get the defaults when the config file is broken", () => {
    writeFileSync(join(configDir(), "config.json"), "{ not json");
    expect(() => readConfig()).toThrow();
    expect(readSettings()).toEqual({ bugs: false, history: true, rollover: 75 });
  });

  it("tandem toggle lists, flips, and rejects unknown settings", () => {
    const repo = tempRepo();
    try {
      expect(runTam(repo.dir, ["toggle"]).stdout).toMatch(/Bug log off[\s\S]*History on/);
      expect(runTam(repo.dir, ["toggle", "bugs"]).stdout).toMatch(/Bug log on/);
      expect(runTam(repo.dir, ["toggle", "rollover", "--at", "80"]).stdout).toMatch(/at 80%/);
      const bad = runTam(repo.dir, ["toggle", "speed"]);
      expect(bad.code).not.toBe(0);
      expect(bad.stderr + bad.stdout).toMatch(/no setting called speed/);
      expect(runTam(repo.dir, ["toggle", "history", "--at", "80"]).code).not.toBe(0);
    } finally {
      repo.cleanup();
    }
  });
});

describe("the bug log", () => {
  it("saves nothing while it's off", () => {
    expect(logBug(bug(), { repo: "r" })).toEqual({
      saved: false,
      reason: expect.stringContaining("off"),
    });
    expect(existsSync(bugLogPath())).toBe(false);
  });

  it("saves entries with where they came from, and caps long fields", () => {
    toggleSetting("bugs");
    const r = logBug(bug({ symptom: "x".repeat(900) }), {
      repo: "tandem",
      taskId: 4,
      skill: "test",
    });
    expect(r.saved).toBe(true);
    const [b] = readBugs();
    expect(b).toMatchObject({ repo: "tandem", taskId: 4, skill: "test", attempts: 3 });
    expect(b?.symptom.length).toBe(500);
    expect(() => logBug(bug({ attempts: 0 }), { repo: "r" })).toThrow();
  });

  it("keeps a 90-day, 200-entry window and drops torn lines", () => {
    toggleSetting("bugs");
    const now = Date.parse("2026-12-10T00:00:00Z");
    const old: Bug = {
      ...(bug() as Bug),
      at: "2026-08-01T00:00:00Z",
      repo: "r",
      taskId: null,
      skill: null,
    };
    writeFileSync(bugLogPath(), `${JSON.stringify(old)}\n{"torn\n`);
    for (let i = 0; i < MAX_BUGS + 5; i++) {
      logBug(bug({ title: `bug ${i}` }), { repo: "r" }, new Date(now + i));
    }
    const kept = readBugs(now + 1000);
    expect(kept).toHaveLength(MAX_BUGS);
    expect(kept[0]?.title).toBe("bug 5"); // the oldest went first
    // the aged and torn lines went at the first log; the rest waits for 50 lines of slack
    expect(readFileSync(bugLogPath(), "utf8").trim().split("\n")).toHaveLength(MAX_BUGS + 5);
    for (let i = 0; i < 46; i++)
      logBug(bug({ title: `more ${i}` }), { repo: "r" }, new Date(now + 300 + i));
    expect(readFileSync(bugLogPath(), "utf8").trim().split("\n")).toHaveLength(MAX_BUGS);
  });

  it("skips lines that aren't bug entries instead of failing", () => {
    toggleSetting("bugs");
    writeFileSync(
      bugLogPath(),
      'null\n42\n"text"\n{}\n{"at":"2026-12-10T00:00:00Z","title":"hand-edited"}\n',
    );
    expect(readBugs()).toEqual([]);
    expect(findPatterns(readBugs()).total).toBe(0);
    expect(logBug(bug(), { repo: "r" }).saved).toBe(true);
    expect(readBugs()).toHaveLength(1);
  });

  it("finds patterns: tallies, average attempts, similar lessons merged", () => {
    const at = "2026-12-01T00:00:00Z";
    const mk = (o: Partial<Bug>): Bug => ({
      ...(bug() as Bug),
      at,
      repo: "a",
      taskId: null,
      skill: null,
      ...o,
    });
    const p = findPatterns([
      mk({ attempts: 2 }),
      mk({ lesson: "Release every lock on every path a task can end.", repo: "b", attempts: 4 }),
      mk({ category: "boundaries", missedBy: "test", lesson: "Test the empty list.", attempts: 3 }),
    ]);
    expect(p.total).toBe(3);
    expect(p.attempts).toBe(3);
    expect(p.byCategory[0]).toEqual({ key: "concurrency", count: 2 });
    expect(p.byRepo).toEqual([
      { key: "a", count: 2 },
      { key: "b", count: 1 },
    ]);
    expect(p.lessons[0]).toMatchObject({ count: 2, categories: ["concurrency"] });
    expect(p.lessons).toHaveLength(2);
    expect(findPatterns([]).total).toBe(0);
  });

  it("tandem bugs and tandem bugs patterns print them", () => {
    toggleSetting("bugs");
    logBug(bug(), { repo: "tandem" });
    const repo = tempRepo();
    try {
      expect(runTam(repo.dir, ["bugs"]).stdout).toMatch(/Lease never released[\s\S]*lesson:/);
      expect(runTam(repo.dir, ["bugs", "patterns"]).stdout).toMatch(
        /1 bug since[\s\S]*concurrency 1[\s\S]*\/tandem:research bugs/,
      );
    } finally {
      repo.cleanup();
    }
  });
});
