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
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { TamError } from "./errors";
import type { AgentName } from "./types";

export const BUNDLED_SKILLS_DIR = fileURLToPath(new URL("../../skills", import.meta.url));
export const DEFAULT_FLOW = ["plan", "write", "test", "deploy"];
/** Flows every config has unless it defines its own under the same name. */
export const BUILTIN_FLOWS: Record<string, string[]> = {
  default: DEFAULT_FLOW,
  "write-test": ["write", "test"], // what delegated subtasks usually run
};
/** The default flow before debug became part of test; configs saved with it are upgraded. */
const OLD_DEFAULT = ["plan", "write", "debug", "test"];
/** The plugin name, so Claude shows skills as `/baton:<skill>`. */
export const PLUGIN_NAME = "baton";

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TAM_CONFIG_DIR) return env.TAM_CONFIG_DIR;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "baton");
}
const userSkillsDir = () => join(configDir(), "skills");
const trashDir = () => join(userSkillsDir(), ".trash");
const configPath = () => join(configDir(), "config.json");

const SkillName = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "use lowercase letters, digits and single hyphens")
  .max(64);

const Config = z.object({
  disabled: z.array(z.string()).default([]),
  flows: z.record(z.string(), z.array(SkillName).min(1)).default({}),
});
export type BatonConfig = z.infer<typeof Config>;

export function readConfig(): BatonConfig {
  const file = configPath();
  if (!existsSync(file)) return { ...Config.parse({}), flows: { ...BUILTIN_FLOWS } };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new TamError("INVALID_INPUT", `${file} isn't valid JSON: ${(err as Error).message}`);
  }
  const parsed = Config.safeParse(raw);
  if (!parsed.success) {
    throw new TamError(
      "INVALID_INPUT",
      `${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
      "fix the file or delete it to go back to the defaults",
    );
  }
  const config = parsed.data;
  if (config.flows.default?.join() === OLD_DEFAULT.join()) delete config.flows.default;
  config.flows = { ...BUILTIN_FLOWS, ...config.flows };
  return config;
}

export function writeConfig(config: BatonConfig): void {
  mkdirSync(configDir(), { recursive: true });
  // built-in flows aren't saved unless changed, so later versions can improve them
  const flows = Object.fromEntries(
    Object.entries(config.flows).filter(([k, v]) => BUILTIN_FLOWS[k]?.join() !== v.join()),
  );
  writeFileSync(configPath(), `${JSON.stringify({ ...config, flows }, null, 2)}\n`);
}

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
