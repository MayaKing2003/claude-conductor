// Skills: bundled ones ship in the package (`skills/`); the user's own live in
// `$XDG_CONFIG_HOME/baton/skills` and win over a bundled skill of the same name.
// `config.json` next to them lists disabled skills and named flows. Claude sessions get
// every enabled skill through one plugin folder of symlinks (`--plugin-dir`), typed as
// `/baton:<skill>`; other agents get a one-line prompt naming the skill file.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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
/** The plugin name, so Claude shows skills as `/baton:<skill>`. */
export const PLUGIN_NAME = "baton";
const userSkillsDir = () => join(configDir(), "skills");
const trashDir = () => join(userSkillsDir(), ".trash");

export type SkillSource = "bundled" | "yours" | "edited";
export interface SkillInfo {
  name: string;
  /** bundled: shipped with Baton; yours: only in your folder; edited: your copy of a bundled one. */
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

/** `description:` from a SKILL.md's frontmatter (single-line values). */
export function skillDescription(text: string): string {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const line = /^description:\s*(.*)$/m.exec(front)?.[1]?.trim() ?? "";
  return line.replace(/^(["'])(.*)\1$/, "$2");
}

export function listSkills(): SkillInfo[] {
  const bundled = new Set(skillNamesIn(BUNDLED_SKILLS_DIR));
  const yours = new Set(skillNamesIn(userSkillsDir()));
  const { disabled } = readConfig();
  return [...new Set([...bundled, ...yours])].sort().map((name) => {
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

export function resolveSkill(name: string): SkillInfo {
  const skill = listSkills().find((s) => s.name === name);
  if (!skill) {
    throw new TamError("NOT_FOUND", `no skill named ${name}`, "see `baton skills` for the list");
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
Print a short summary. If Baton's \`finish_step\` tool is available, call it with \`output\`
(a file the next step can read, if any), a \`summary\`, and \`outcome\` \`done\` or \`blocked\`.
`;

/** Create a new skill of your own from a scaffold. */
export function newSkill(name: string): SkillInfo {
  validName(name);
  if (listSkills().some((s) => s.name === name)) {
    throw new TamError(
      "CONFLICT",
      `a skill named ${name} already exists`,
      `baton skills edit ${name}`,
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
 * Remove a skill. Your files are moved to `.trash/`, never deleted; a bundled skill can't
 * be deleted (upgrades bring it back), so it is disabled instead.
 */
export function removeSkill(name: string): {
  name: string;
  trashed: string | null;
  disabled: boolean;
  inFlows: string[];
} {
  const skill = resolveSkill(name);
  const trashed = skill.source === "bundled" ? null : toTrash(skill.path, name);
  const disabled = skill.source !== "yours";
  if (disabled) setDisabled(name, true);
  const inFlows = Object.entries(readConfig().flows)
    .filter(([, steps]) => steps.includes(name))
    .map(([flow]) => flow);
  return { name, trashed, disabled, inFlows };
}

/**
 * Undo changes to a skill: re-enable it, put back your edited copy's original (the bundled
 * one), or bring back a skill of yours from `.trash/`.
 */
export function restoreSkill(name: string): SkillInfo & { restored: string } {
  validName(name);
  const existing = listSkills().find((s) => s.name === name);
  if (existing?.source === "edited") {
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
        .filter((d) => d.startsWith(`${name}-`))
        .sort()
        .at(-1)
    : undefined;
  if (!trashed) throw new TamError("NOT_FOUND", `no skill named ${name}, and nothing in the trash`);
  renameSync(join(trashDir(), trashed), join(userSkillsDir(), name));
  setDisabled(name, false);
  return { ...resolveSkill(name), restored: "from the trash" };
}

/**
 * (Re)build the plugin folder Claude sessions load with `--plugin-dir`: a manifest plus a
 * symlink per enabled skill, so edits apply the next time a skill runs. Returns its path.
 */
export function buildPlugin(dbPath: string, version: string): string {
  const dir = join(dirname(dbPath), "plugin");
  rmSync(join(dir, "skills"), { recursive: true, force: true });
  mkdirSync(join(dir, "skills"), { recursive: true });
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(dir, ".claude-plugin", "plugin.json"),
    `${JSON.stringify({ name: PLUGIN_NAME, description: "Baton skills", version }, null, 2)}\n`,
  );
  for (const s of listSkills().filter((s) => s.enabled)) {
    symlinkSync(s.path, join(dir, "skills", s.name), "dir");
  }
  return dir;
}

/** The single line to type for a step: a slash command in Claude, a pointer elsewhere. */
export function skillPrompt(agent: AgentName, name: string, input = ""): string {
  const arg = input.replace(/\s+/g, " ").trim();
  if (agent === "claude") return `/${PLUGIN_NAME}:${name}${arg ? ` ${arg}` : ""}`;
  const file = join(resolveSkill(name).path, "SKILL.md");
  return `Use the Baton skill "${name}": read ${file} and follow it.${arg ? ` Input: ${arg}` : ""}`;
}
