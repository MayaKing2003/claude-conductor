// Tandem's settings: `$XDG_CONFIG_HOME/tandem/config.json` (or TAM_CONFIG_DIR). Disabled
// skills, named flows, and the switches `tandem toggle` flips (bugs, history, rollover).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { TamError } from "./errors";

export const DEFAULT_FLOW = ["plan", "write", "test", "deploy"];
/** Flows every config has unless it defines its own under the same name. */
export const BUILTIN_FLOWS: Record<string, string[]> = {
  default: DEFAULT_FLOW,
  "write-test": ["write", "test"], // what delegated subtasks usually run
};
/** The default flow before debug became part of test; configs saved with it are upgraded. */
const OLD_DEFAULT = ["plan", "write", "debug", "test"];

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TAM_CONFIG_DIR) return env.TAM_CONFIG_DIR;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tandem");
}
export const configPath = () => join(configDir(), "config.json");

export const SkillName = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "use lowercase letters, digits and single hyphens")
  .max(64);

/** Rollover starts when this share of the context window is used (Claude compacts near the top). */
export const DEFAULT_ROLLOVER_AT = 75;

const Config = z.looseObject({
  disabled: z.array(z.string()).default([]),
  flows: z.record(z.string(), z.array(SkillName).min(1)).default({}),
  /** The test skill logs bigger bugs (the bug log). */
  bugs: z.boolean().default(false),
  /** Keep every checkpoint and resume past conversations (off: latest summary only). */
  history: z.boolean().default(true),
  /** Percent of context at which a session rolls over to a fresh one; false: never. */
  rollover: z
    .union([z.literal(false), z.number().int().min(50).max(95)])
    .default(DEFAULT_ROLLOVER_AT),
});
export type TandemConfig = z.infer<typeof Config>;

export function readConfig(): TandemConfig {
  const file = configPath();
  if (!existsSync(file)) return { ...Config.parse({}), flows: { ...BUILTIN_FLOWS } };
  let raw: unknown;
  try {
    const text = readFileSync(file, "utf8");
    raw = text.trim() ? (JSON.parse(text) ?? {}) : {};
  } catch (err) {
    throw new TamError(
      "INVALID_INPUT",
      `${file} isn't valid JSON: ${(err as Error).message}`,
      `fix ${file}, or delete it to go back to the defaults`,
    );
  }
  const parsed = Config.safeParse(raw);
  if (!parsed.success) {
    throw new TamError(
      "INVALID_INPUT",
      `${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
      `fix ${file}, or delete it to go back to the defaults`,
    );
  }
  const config = parsed.data;
  if (config.flows.default?.join() === OLD_DEFAULT.join()) delete config.flows.default;
  config.flows = { ...BUILTIN_FLOWS, ...config.flows };
  return config;
}

export function writeConfig(config: TandemConfig): void {
  mkdirSync(configDir(), { recursive: true });
  // built-in flows aren't saved unless changed, so later versions can improve them
  const flows = Object.fromEntries(
    Object.entries(config.flows).filter(([k, v]) => BUILTIN_FLOWS[k]?.join() !== v.join()),
  );
  writeFileSync(configPath(), `${JSON.stringify({ ...config, flows }, null, 2)}\n`);
}

export const SETTINGS = ["bugs", "history", "rollover"] as const;
export type Setting = (typeof SETTINGS)[number];

/** Flip a setting (rollover: on at `at`, or the default, / off). Returns the new config. */
export function toggleSetting(name: Setting, at?: number): TandemConfig {
  const config = readConfig();
  if (name === "rollover") {
    const next = at !== undefined ? at : config.rollover === false ? DEFAULT_ROLLOVER_AT : false;
    const parsed = Config.shape.rollover.safeParse(next);
    if (!parsed.success) {
      throw new TamError("INVALID_INPUT", "rollover must be a percent from 50 to 95");
    }
    config.rollover = parsed.data;
  } else config[name] = !config[name];
  writeConfig(config);
  return config;
}

/** The settings, for hooks and agent tools: a broken config file means the defaults. */
export function readSettings(): Pick<TandemConfig, Setting> {
  try {
    const { bugs, history, rollover } = readConfig();
    return { bugs, history, rollover };
  } catch {
    const { bugs, history, rollover } = Config.parse({});
    return { bugs, history, rollover };
  }
}
