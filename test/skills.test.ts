// Skills library: bundled skills, your own, precedence, remove/restore, the plugin folder.
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUNDLED_SKILLS_DIR,
  buildPlugin,
  editSkill,
  listSkills,
  newSkill,
  readConfig,
  removeSkill,
  restoreSkill,
  skillDescription,
  skillPrompt,
  writeConfig,
} from "../src/core";
import { runTam, tempRepo } from "./helpers";

let repo: ReturnType<typeof tempRepo>;
let cfg: string;
beforeEach(() => {
  repo = tempRepo();
  cfg = join(repo.root, "config");
  vi.stubEnv("TAM_CONFIG_DIR", cfg);
});
afterEach(() => {
  vi.unstubAllEnvs();
  repo.cleanup();
});

const names = () => listSkills().map((s) => `${s.name}:${s.source}:${s.enabled ? "on" : "off"}`);

describe("skills library", () => {
  it("ships plan, write, test, deploy, research and flow, each with a name, a description and a trigger", () => {
    expect(names()).toEqual([
      "plan:bundled:on",
      "write:bundled:on",
      "test:bundled:on",
      "deploy:bundled:on",
      "flow:bundled:on",
      "research:bundled:on",
    ]);
    for (const s of listSkills()) {
      const text = readFileSync(join(s.path, "SKILL.md"), "utf8");
      expect(text).toMatch(new RegExp(`^---\\nname: ${s.name}\\n`));
      expect(s.description.length).toBeGreaterThan(40);
      expect(s.description.length).toBeLessThanOrEqual(1024); // Agent Skills limit
      expect(text.split("\n").length).toBeLessThan(500); // Anthropic's guidance
      expect(text).toContain("finish_step"); // every step reports back for chains
      expect(text).toMatch(/\*\*Runs when:\*\* .*Never\s+on its own\./s); // what triggers it
    }
    expect(readConfig().flows).toEqual({
      default: ["plan", "write", "test", "deploy"],
      "write-test": ["write", "test"],
    });
  });

  it("upgrades a saved default flow from before debug joined test, and saves only changed flows", () => {
    mkdirSync(cfg, { recursive: true });
    writeFileSync(
      join(cfg, "config.json"),
      JSON.stringify({ flows: { default: ["plan", "write", "debug", "test"], quick: ["write"] } }),
    );
    expect(readConfig().flows).toMatchObject({
      default: ["plan", "write", "test", "deploy"],
      quick: ["write"],
    });
    writeConfig(readConfig());
    expect(JSON.parse(readFileSync(join(cfg, "config.json"), "utf8")).flows).toEqual({
      quick: ["write"],
    });
  });

  it("lets your own skill override a bundled one, and edit copies before changing", () => {
    const e = editSkill("plan");
    expect(e.copied).toBe(true);
    expect(e.path).toBe(join(cfg, "skills", "plan"));
    writeFileSync(join(e.path, "SKILL.md"), "---\nname: plan\ndescription: Mine.\n---\nmine\n");
    expect(listSkills().find((s) => s.name === "plan")).toMatchObject({
      source: "edited",
      description: "Mine.",
    });
    expect(readFileSync(join(BUNDLED_SKILLS_DIR, "plan", "SKILL.md"), "utf8")).not.toContain(
      "mine",
    );
    expect(editSkill("plan").copied).toBe(false); // already yours

    // restore puts back the bundled one; your copy goes to the trash, not away
    expect(restoreSkill("plan").source).toBe("bundled");
    expect(existsSync(join(cfg, "skills", ".trash"))).toBe(true);
  });

  it("creates, removes (to the trash) and restores a skill of your own", () => {
    const s = newSkill("review");
    expect(s).toMatchObject({ name: "review", source: "yours", enabled: true });
    expect(() => newSkill("review")).toThrow(/already exists/);
    expect(() => newSkill("Bad Name")).toThrow(/bad skill name/);

    const r = removeSkill("review");
    expect(r.trashed).toContain(join(".trash", "review-"));
    expect(existsSync(r.trashed as string)).toBe(true);
    expect(names()).not.toContain("review:yours:on");
    expect(restoreSkill("review").restored).toBe("from the trash");
    expect(names()).toContain("review:yours:on");
  });

  it("turns off a bundled skill instead of deleting it, and warns about flows using it", () => {
    const r = removeSkill("deploy");
    expect(r).toMatchObject({ trashed: null, disabled: true, inFlows: ["default"] });
    expect(names()).toContain("deploy:bundled:off");
    expect(existsSync(join(BUNDLED_SKILLS_DIR, "deploy", "SKILL.md"))).toBe(true);
    restoreSkill("deploy");
    expect(names()).toContain("deploy:bundled:on");
  });

  it("rejects a broken config with the file and the problem", () => {
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, "config.json"), JSON.stringify({ flows: { quick: [] } }));
    expect(() => readConfig()).toThrow(/flows\.quick/);
    writeFileSync(join(cfg, "config.json"), "{ nope");
    expect(() => readConfig()).toThrow(/isn't valid JSON/);
  });

  it("builds one plugin folder of symlinks to the enabled skills", () => {
    removeSkill("test");
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    const dir = buildPlugin(dbPath, "9.9.9");
    expect(
      JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")),
    ).toMatchObject({
      name: "tandem",
      version: "9.9.9",
    });
    const linked = ["deploy", "plan", "research", "write"];
    for (const n of linked) {
      expect(lstatSync(join(dir, "skills", n)).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(dir, "skills", n))).toBe(join(BUNDLED_SKILLS_DIR, n));
    }
    expect(existsSync(join(dir, "skills", "test"))).toBe(false);
    buildPlugin(dbPath, "9.9.9"); // rebuilding is safe
  });

  it("types /tandem:<skill> in Claude and a one-line pointer elsewhere", () => {
    expect(skillPrompt("claude", "write", "plans/3-x.md\nmode=auto")).toBe(
      "/tandem:write plans/3-x.md mode=auto",
    );
    const codex = skillPrompt("codex", "plan", "add search");
    expect(codex).toBe(
      `Use the Tandem skill "plan": read ${join(BUNDLED_SKILLS_DIR, "plan", "SKILL.md")} and follow it. Input: add search`,
    );
    expect(codex).not.toContain("\n");
  });

  it("reads single-line descriptions, quoted or not", () => {
    expect(skillDescription('---\nname: x\ndescription: "Does x."\n---\n')).toBe("Does x.");
    expect(skillDescription("no frontmatter")).toBe("");
  });

  it("reads descriptions from files with Windows line endings and from folded blocks", () => {
    expect(skillDescription("---\r\nname: x\r\ndescription: Does x.\r\n---\r\nbody\r\n")).toBe(
      "Does x.",
    );
    expect(
      skillDescription("---\nname: x\ndescription: >\n  Does x,\n  then y.\nother: 1\n---\n"),
    ).toBe("Does x, then y.");
    expect(skillDescription("---\ndescription: |-\n  one\n  two\n---\n")).toBe("one\ntwo");
  });

  it("restores only the exact skill from the trash, not one whose name starts the same", () => {
    newSkill("foo-bar");
    removeSkill("foo-bar");
    expect(() => restoreSkill("foo")).toThrow(/nothing in the trash/);
    newSkill("foo");
    removeSkill("foo");
    expect(restoreSkill("foo").restored).toBe("from the trash");
    expect(names()).toContain("foo:yours:on");
    expect(names()).not.toContain("foo-bar:yours:on");
    expect(restoreSkill("foo-bar").restored).toBe("from the trash");
  });

  it("turns off an edited skill without trashing it, so restore brings back your edits", () => {
    const e = editSkill("plan");
    writeFileSync(join(e.path, "SKILL.md"), "---\nname: plan\ndescription: Mine.\n---\nmine\n");
    const r = removeSkill("plan");
    expect(r).toMatchObject({ trashed: null, disabled: true });
    expect(existsSync(join(cfg, "skills", ".trash"))).toBe(false);
    expect(names()).toContain("plan:edited:off");
    expect(restoreSkill("plan")).toMatchObject({ source: "edited", enabled: true });
    expect(readFileSync(join(cfg, "skills", "plan", "SKILL.md"), "utf8")).toContain("mine");
  });

  it("names the config file and the fix when it isn't valid JSON", () => {
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, "config.json"), "{ nope");
    expect(() => listSkills()).toThrow(
      expect.objectContaining({
        code: "INVALID_INPUT",
        hint: expect.stringContaining(join(cfg, "config.json")),
      }),
    );
  });

  it("fixes the plugin folder in place: drops stale links, repoints wrong ones", () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    const dir = buildPlugin(dbPath, "1.0.0");
    const skills = join(dir, "skills");
    symlinkSync(BUNDLED_SKILLS_DIR, join(skills, "gone"), "dir");
    rmSync(join(skills, "plan"));
    symlinkSync(join(BUNDLED_SKILLS_DIR, "write"), join(skills, "plan"), "dir");
    buildPlugin(dbPath, "1.0.0");
    expect(readdirSync(skills).sort()).toEqual([
      "deploy",
      "flow",
      "plan",
      "research",
      "test",
      "write",
    ]);
    expect(readlinkSync(join(skills, "plan"))).toBe(join(BUNDLED_SKILLS_DIR, "plan"));
  });

  it("survives several launches building the plugin folder at the same time", async () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    const script = join(import.meta.dirname, "fixtures", "build-plugin.mjs");
    const runs = Array.from(
      { length: 4 },
      () =>
        new Promise<{ code: number | null; stderr: string }>((done) => {
          const child = spawn(process.execPath, [script, dbPath, "40"], {
            env: { ...process.env, TAM_CONFIG_DIR: cfg },
          });
          let stderr = "";
          child.stderr.on("data", (d) => {
            stderr += d;
          });
          child.on("close", (code) => done({ code, stderr }));
        }),
    );
    for (const r of await Promise.all(runs)) expect(r).toEqual({ code: 0, stderr: "" });
    const skills = join(repo.dir, ".git", "tam", "plugin", "skills");
    expect(readdirSync(skills).sort()).toEqual([
      "deploy",
      "flow",
      "plan",
      "research",
      "test",
      "write",
    ]);
  }, 30_000);
});

describe("tandem skills (CLI)", () => {
  const env = () => ({ TAM_CONFIG_DIR: cfg, EDITOR: "" });
  it("lists, creates, edits, removes and restores with --json", () => {
    const list = JSON.parse(runTam(repo.dir, ["skills", "--json"], env()).stdout);
    expect(list.skills.map((s: { name: string }) => s.name)).toEqual([
      "plan",
      "write",
      "test",
      "deploy",
      "flow",
      "research",
    ]);
    expect(list.flows.default).toEqual(["plan", "write", "test", "deploy"]);

    expect(runTam(repo.dir, ["skills", "new", "review"], env()).stdout).toContain(
      join(cfg, "skills", "review", "SKILL.md"),
    );
    expect(runTam(repo.dir, ["skills", "edit", "write"], env()).stdout).toContain(
      "Copied the bundled write to your folder.",
    );
    expect(runTam(repo.dir, ["skills", "show", "plan"], env()).stdout).toContain("name: plan");
    expect(runTam(repo.dir, ["skills", "rm", "deploy"], env()).stdout).toContain(
      "Still listed in flow default",
    );
    expect(runTam(repo.dir, ["skills", "restore", "deploy"], env()).stdout).toContain(
      "Restored deploy",
    );
    const err = runTam(repo.dir, ["skills", "show", "nope"], env());
    expect(err.code).toBe(1);
    expect(err.stderr).toContain("no skill named nope");
  });
});
