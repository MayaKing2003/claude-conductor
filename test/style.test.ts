import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addGuideline,
  BUNDLED_STYLE,
  checkStyle,
  compareGuidelines,
  configDir,
  createGoal,
  createTask,
  getTaskContext,
  initStyle,
  openDb,
  parseStyle,
  personalStylePath,
  readStyle,
  setDocMode,
} from "../src/core";
import { runTam, tempRepo } from "./helpers";

describe("style guide", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("the starter guide parses, stays within its limits, and doesn't contradict itself", () => {
    const g = parseStyle(BUNDLED_STYLE, readFileSync(BUNDLED_STYLE, "utf8"));
    expect(g.mode).toBe("humans");
    expect(g.sections).toEqual([
      "Documentation",
      "Naming",
      "Files and folders",
      "Signposting",
      "Errors",
      "Tests",
      "Commits",
      "Dependencies",
      "Enforced",
      "Misc",
    ]);
    initStyle(repo.dir);
    const c = checkStyle(repo.dir);
    expect(c.tooLong).toBe(false);
    expect(c.issues).toEqual([]);
  });

  it("init copies the starter once, preferring your own starter", () => {
    const r = initStyle(repo.dir, "agents");
    expect(r).toMatchObject({ created: true, from: BUNDLED_STYLE });
    expect(readStyle(repo.dir)?.mode).toBe("agents");
    expect(initStyle(repo.dir).created).toBe(false);

    const other = tempRepo();
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(
      personalStylePath(),
      "# Style guide\n\nDocumentation mode: agents\n\n## Misc\n- Mine.\n",
    );
    try {
      expect(initStyle(other.dir).from).toBe(personalStylePath());
      expect(readStyle(other.dir)?.guidelines.map((g) => g.text)).toEqual(["Mine."]);
    } finally {
      other.cleanup();
      rmSync(personalStylePath()); // leave no personal starter behind
    }
  });

  it("switches documentation mode", () => {
    initStyle(repo.dir);
    expect(setDocMode(repo.dir, "agents").mode).toBe("agents");
    expect(readFileSync(join(repo.dir, ".tandem", "style.md"), "utf8")).toContain(
      "Documentation mode: agents",
    );
    expect(() => setDocMode(repo.dir, "robots" as never)).toThrow(
      /unknown documentation mode: robots/,
    );
  });

  it("refuses a bad mode before creating anything", () => {
    expect(() => initStyle(repo.dir, "bogus" as never)).toThrow(/unknown documentation mode/);
    expect(existsSync(join(repo.dir, ".tandem", "style.md"))).toBe(false);
  });

  it("sets the mode in a guide with no title or no mode line", () => {
    const file = join(repo.dir, ".tandem", "style.md");
    mkdirSync(join(repo.dir, ".tandem"), { recursive: true });
    writeFileSync(file, "## Naming\n- Short names.\n");
    expect(setDocMode(repo.dir, "agents").mode).toBe("agents");
    expect(readFileSync(file, "utf8")).toBe(
      "Documentation mode: agents\n\n## Naming\n- Short names.\n",
    );
    writeFileSync(file, "<!-- top -->\n# Style\n## Naming\n");
    expect(setDocMode(repo.dir, "humans").mode).toBe("humans");
    expect(readFileSync(file, "utf8")).toBe(
      "<!-- top -->\n# Style\n\nDocumentation mode: humans\n## Naming\n",
    );
  });

  it("tells duplicates and contradictions apart from unrelated rules", () => {
    expect(
      compareGuidelines(
        "Prefer early returns over nested ifs.",
        "Prefer early returns to nested if blocks.",
      ),
    ).toBe("duplicate");
    expect(
      compareGuidelines(
        "Use default exports for components.",
        "Never use default exports for components.",
      ),
    ).toBe("conflict");
    expect(
      compareGuidelines("Pin versions with the lockfile.", "One logical change per commit."),
    ).toBeUndefined();
  });

  it("adds a guideline to a section, refusing duplicates and contradictions unless forced", () => {
    initStyle(repo.dir);
    const r = addGuideline(repo.dir, "Prefer early returns over nested ifs.", { section: "misc" });
    expect(r.added.section).toBe("Misc");
    expect(
      addGuideline(repo.dir, "Name React hooks useX.", { section: "Naming" }).added.section,
    ).toBe("Naming");
    expect(() => addGuideline(repo.dir, "Prefer early returns to nested if blocks.")).toThrow(
      /already covered by line/,
    );
    expect(() => addGuideline(repo.dir, "Never prefer early returns over nested ifs.")).toThrow(
      /may contradict/,
    );
    addGuideline(repo.dir, "Never prefer early returns over nested ifs.", { force: true });
    const text = readFileSync(join(repo.dir, ".tandem", "style.md"), "utf8");
    const naming = text.slice(text.indexOf("## Naming"), text.indexOf("### Glossary"));
    expect(naming).toContain("- Name React hooks useX.");
    expect(checkStyle(repo.dir).issues.map((i) => i.kind)).toEqual(["conflict"]);
  });

  it("refuses to grow past the limit", () => {
    initStyle(repo.dir);
    for (let i = 0; (readStyle(repo.dir)?.guidelines.length ?? 0) < 60; i++) {
      addGuideline(repo.dir, `Rule number ${i} about topic${i}x${i}.`, { force: true });
    }
    expect(() => addGuideline(repo.dir, "Use tabs in makefiles.")).toThrow(/past 60/);
    expect(checkStyle(repo.dir).tooLong).toBe(false); // at the limit, not over
  });

  it("the session brief names the style guide and its mode", () => {
    const db = openDb(":memory:");
    try {
      const goalId = createGoal(db, { title: "g" }).id;
      const t = createTask(db, { goalId, title: "t" });
      db.prepare("UPDATE tasks SET worktree_path = ? WHERE id = ?").run(repo.dir, t.id);
      expect(getTaskContext(db, t.id).brief).not.toContain("Style guide");
      initStyle(repo.dir, "agents");
      expect(getTaskContext(db, t.id).brief).toContain(
        "Style guide: .tandem/style.md (documentation mode: agents); follow it when writing code.",
      );
    } finally {
      db.close();
    }
  });

  it("tandem style commands", () => {
    expect(runTam(repo.dir, ["style"]).stdout).toContain("No style guide yet");
    expect(runTam(repo.dir, ["style", "init", "--docs", "agents"]).stdout).toContain("Created");
    expect(existsSync(join(repo.dir, ".tandem", "style.md"))).toBe(true);
    expect(
      runTam(repo.dir, ["style", "add", "Use", "zod", "for", "input", "validation."]).stdout,
    ).toContain("Added to Misc");
    expect(runTam(repo.dir, ["style", "docs", "humans"]).stdout).toContain(
      "Documentation mode: humans",
    );
    expect(runTam(repo.dir, ["style", "check"]).stdout).toContain(
      "No duplicates or contradictions",
    );
  });
});
