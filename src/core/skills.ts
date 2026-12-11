// Skills: bundled ones ship in the package (`skills/`); the user's own live in
// `$XDG_CONFIG_HOME/tandem/skills` and win over a bundled skill of the same name.
// `config.json` next to them lists disabled skills and named flows. Claude sessions get
// every enabled skill through one plugin folder of symlinks (`--plugin-dir`), typed as
// `/tandem:<skill>`; other agents get a one-line prompt naming the skill file.
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir, readConfig, SkillName, writeConfig } from "./config";
import { TamError } from "./errors";
import type { AgentName } from "./types";

export const BUNDLED_SKILLS_DIR = fileURLToPath(new URL("../../skills", import.meta.url));
/** The plugin name, so Claude shows skills as `/tandem:<skill>`. */
export const PLUGIN_NAME = "tandem";
const userSkillsDir = () => join(configDir(), "skills");
const trashDir = () => join(userSkillsDir(), ".trash");

export type SkillSource = "bundled" | "yours" | "edited";
export interface SkillInfo {
  name: string;
  /** bundled: shipped with Tandem; yours: only in your folder; edited: your copy of a bundled one. */
  source: SkillSource;
  enabled: boolean;
  description: string;
  /** Folder that holds the SKILL.md in use. */
  path: string;
}

const skillNamesIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => !e.name.startsWith(".") && existsSync(join(dir, e.name, "SKILL.md")))
        .map((e) => e.name)
    : [];

/**
 * `description:` from a SKILL.md's frontmatter: a single-line value, quoted or not, or a
 * YAML block (`>` folded, `|` literal) read from the indented lines below it.
 */
export function skillDescription(text: string): string {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.replace(/\r/g, "") ?? "";
  const lines = front.split("\n");
  const at = lines.findIndex((l) => l.startsWith("description:"));
  if (at < 0) return "";
  const value = lines[at]?.replace(/^description:\s*/, "").trim() ?? "";
  if (/^[>|][+-]?$/.test(value)) {
    const body: string[] = [];
    for (const l of lines.slice(at + 1)) {
      if (l.trim() && !/^\s/.test(l)) break;
      body.push(l.trim());
    }
    return body.join(value.startsWith(">") ? " " : "\n").trim();
  }
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

/** The first sentence of a description, for one-line lists. */
export const firstSentence = (description: string): string =>
  description.split(/(?<=\.)\s/)[0] ?? "";

/** The main workflow comes first in every list, in the order it runs; the rest by name. */
const WORKFLOW = ["plan", "write", "test", "deploy"];
const workflowOrder = (a: string, b: string): number => {
  const rank = (n: string) => (WORKFLOW.includes(n) ? WORKFLOW.indexOf(n) : WORKFLOW.length);
  return rank(a) - rank(b) || a.localeCompare(b);
};

export function listSkills(): SkillInfo[] {
  const bundled = new Set(skillNamesIn(BUNDLED_SKILLS_DIR));
  const yours = new Set(skillNamesIn(userSkillsDir()));
  const { disabled } = readConfig();
  return [...new Set([...bundled, ...yours])].sort(workflowOrder).map((name) => {
    const path = yours.has(name) ? join(userSkillsDir(), name) : join(BUNDLED_SKILLS_DIR, name);
    return {
      name,
      source: !yours.has(name) ? "bundled" : bundled.has(name) ? "edited" : "yours",
      enabled: !disabled.includes(name),
      description: skillDescription(readFileSync(join(path, "SKILL.md"), "utf8")),
      path,
    };
  });
}

/** Whether a skill exists and is turned on. A removed skill counts as off, not an error. */
export function skillOn(name: string): boolean {
  return listSkills().some((s) => s.name === name && s.enabled);
}

export function resolveSkill(name: string): SkillInfo {
  const skill = listSkills().find((s) => s.name === name);
  if (!skill) {
    throw new TamError("NOT_FOUND", `no skill named ${name}`, "see `tandem skills` for the list");
  }
  return skill;
}

function validName(name: string): string {
  const r = SkillName.safeParse(name);
  if (!r.success)
    throw new TamError("INVALID_INPUT", `bad skill name "${name}": ${r.error.issues[0]?.message}`);
  return name;
}

const scaffold = (name: string) => `---
name: ${name}
description: What this skill does, and when to use it (Claude reads this to decide).
argument-hint: "[input]"
disable-model-invocation: true
---

What this step should achieve, in one sentence.

Input: $ARGUMENTS

## Steps
1. ...

## Finish
Print a short summary. If Tandem's \`finish_step\` tool is available, call it with \`output\`
(a file the next step can read, if any), a \`summary\`, and \`outcome\` \`done\` or \`blocked\`.
`;

/** Create a new skill of your own from a scaffold. */
export function newSkill(name: string): SkillInfo {
  validName(name);
  if (listSkills().some((s) => s.name === name)) {
    throw new TamError(
      "CONFLICT",
      `a skill named ${name} already exists`,
      `tandem skills edit ${name}`,
    );
  }
  const dir = join(userSkillsDir(), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), scaffold(name));
  return resolveSkill(name);
}

/** Your editable copy of a skill: bundled ones are copied to your folder on first edit. */
export function editSkill(name: string): SkillInfo & { copied: boolean } {
  const skill = resolveSkill(name);
  if (skill.source !== "bundled") return { ...skill, copied: false };
  cpSync(skill.path, join(userSkillsDir(), name), { recursive: true });
  return { ...resolveSkill(name), copied: true };
}

/** Trash entries are `<name>-<ISO time, : and . as ->`, e.g. `plan-2026-12-10T09-30-00-000Z`. */
const TRASH_ENTRY = /^(.+)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

function toTrash(dir: string, name: string): string {
  mkdirSync(trashDir(), { recursive: true });
  const dest = join(trashDir(), `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  renameSync(dir, dest);
  return dest;
}

function setDisabled(name: string, disabled: boolean): void {
  const config = readConfig();
  const rest = config.disabled.filter((n) => n !== name);
  writeConfig({ ...config, disabled: disabled ? [...rest, name] : rest });
}

/**
 * Remove a skill. Your own skill's files are moved to `.trash/`, never deleted. A bundled
 * skill can't be deleted (upgrades bring it back), so it is disabled instead; so is your
 * edited copy of one, which stays in place so `restore` turns it back on with your edits.
 */
export function removeSkill(name: string): {
  name: string;
  trashed: string | null;
  disabled: boolean;
  /** Folder of your edited copy, left in place. */
  kept: string | null;
  inFlows: string[];
} {
  const skill = resolveSkill(name);
  const trashed = skill.source === "yours" ? toTrash(skill.path, name) : null;
  const kept = skill.source === "edited" ? skill.path : null;
  const disabled = skill.source !== "yours";
  if (disabled) setDisabled(name, true);
  const inFlows = Object.entries(readConfig().flows)
    .filter(([, steps]) => steps.includes(name))
    .map(([flow]) => flow);
  return { name, trashed, disabled, kept, inFlows };
}

/**
 * Undo changes to a skill: turn it back on (an edited copy keeps your edits), go from an
 * edited copy that is on back to the bundled one, or bring a skill of yours back from
 * `.trash/`.
 */
export function restoreSkill(name: string): SkillInfo & { restored: string } {
  validName(name);
  const existing = listSkills().find((s) => s.name === name);
  if (existing?.source === "edited" && existing.enabled) {
    toTrash(existing.path, name);
    setDisabled(name, false);
    return { ...resolveSkill(name), restored: "the bundled version (your copy is in .trash)" };
  }
  if (existing) {
    setDisabled(name, false);
    return { ...resolveSkill(name), restored: "enabled" };
  }
  const trashed = existsSync(trashDir())
    ? readdirSync(trashDir())
        .filter((d) => TRASH_ENTRY.exec(d)?.[1] === name)
        .sort()
        .at(-1)
    : undefined;
  if (!trashed) throw new TamError("NOT_FOUND", `no skill named ${name}, and nothing in the trash`);
  renameSync(join(trashDir(), trashed), join(userSkillsDir(), name));
  setDisabled(name, false);
  return { ...resolveSkill(name), restored: "from the trash" };
}

const linkTarget = (path: string): string | null => {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
};

const TMP_SUFFIX = ".tandem-tmp";

/** Make `path` with `write` under a temp name, then rename it over: readers never see a gap. */
function replaceAtomically(path: string, write: (tmp: string) => void): void {
  const tmp = `${path}.${process.pid}-${randomBytes(4).toString("hex")}${TMP_SUFFIX}`;
  try {
    write(tmp);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Bring the plugin folder Claude sessions load with `--plugin-dir` up to date: a manifest
 * plus a symlink per enabled skill, so edits apply the next time a skill runs. It runs on
 * every Claude launch, sometimes several at once, while running sessions read it, so it
 * fixes entries in place instead of starting over. Returns its path.
 */
export function buildPlugin(dbPath: string, version: string): string {
  const dir = join(dirname(dbPath), "plugin");
  const skillsDir = join(dir, "skills");
  mkdirSync(skillsDir, { recursive: true });
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  const manifest = join(dir, ".claude-plugin", "plugin.json");
  const json = `${JSON.stringify({ name: PLUGIN_NAME, description: "Tandem skills", version }, null, 2)}\n`;
  if (!existsSync(manifest) || readFileSync(manifest, "utf8") !== json) {
    replaceAtomically(manifest, (tmp) => writeFileSync(tmp, json));
  }
  const want = new Map<string, string>();
  for (const s of listSkills()) if (s.enabled) want.set(s.name, s.path);
  for (const entry of readdirSync(skillsDir)) {
    // another launch's temp link is its own to rename or clean up
    if (!want.has(entry) && !entry.endsWith(TMP_SUFFIX)) {
      rmSync(join(skillsDir, entry), { recursive: true, force: true });
    }
  }
  for (const [name, target] of want) {
    const link = join(skillsDir, name);
    if (linkTarget(link) === target) continue;
    try {
      symlinkSync(target, link, "dir");
      continue;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (linkTarget(link) === target) continue; // another launch just made it
    if (linkTarget(link) === null) rmSync(link, { recursive: true, force: true }); // not a link
    replaceAtomically(link, (tmp) => symlinkSync(target, tmp, "dir"));
  }
  return dir;
}

/** The single line to type for a step: a slash command in Claude, a pointer elsewhere. */
export function skillPrompt(agent: AgentName, name: string, input = ""): string {
  const arg = input.replace(/\s+/g, " ").trim();
  if (agent === "claude") return `/${PLUGIN_NAME}:${name}${arg ? ` ${arg}` : ""}`;
  const file = join(resolveSkill(name).path, "SKILL.md");
  return `Use the Tandem skill "${name}": read ${file} and follow it.${arg ? ` Input: ${arg}` : ""}`;
}
