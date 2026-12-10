// `baton skills`: list, add, edit, remove, and restore the skills agents can run.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import {
  editSkill,
  listSkills,
  newSkill,
  readConfig,
  removeSkill,
  resolveSkill,
  restoreSkill,
  type SkillInfo,
} from "../core";
import { action, TASKS } from "./output";
import { bold, dim, green, yellow } from "./style";

const SOURCE_LABEL = { bundled: "bundled", yours: "yours", edited: "yours (edited)" } as const;

function skillTable(skills: SkillInfo[], flows: Record<string, string[]>): string {
  if (skills.length === 0) return "No skills. Create one with `baton skills new <name>`.";
  const width = Math.max(...skills.map((s) => s.name.length));
  const lines = skills.map((s) => {
    const state = s.enabled ? green("on ") : yellow("off");
    const summary = s.description.split(/(?<=\.)\s/)[0] ?? "";
    return `${state} ${bold(s.name.padEnd(width))}  ${dim(SOURCE_LABEL[s.source].padEnd(14))} ${summary}`;
  });
  const flowLines = Object.entries(flows).map(
    ([name, steps]) => `  ${bold(name)}: ${steps.join(" → ")}`,
  );
  return [
    ...lines,
    "",
    dim("Flows (run in order by `baton flow`):"),
    ...flowLines,
    "",
    dim(
      "In a Claude session started by Baton, type /baton:<skill>. Edit: baton skills edit <name>",
    ),
  ].join("\n");
}

/** Open `file` in $VISUAL / $EDITOR when a person is at the terminal. */
function openEditor(file: string, json: boolean): boolean {
  const editor = process.env.VISUAL || process.env.EDITOR;
  if (json || !editor || !process.stdin.isTTY || !process.stdout.isTTY) return false;
  spawnSync(editor, [file], { stdio: "inherit", shell: true });
  return true;
}

export function registerSkillCommands(program: Command): void {
  const skills = program
    .command("skills")
    .helpGroup(TASKS)
    .description(
      "The skills agents run (plan, write, test, deploy, research, and your own); lists them",
    )
    .action(
      action(
        () => ({ skills: listSkills(), flows: readConfig().flows }),
        (r) => skillTable(r.skills, r.flows),
        { db: false },
      ),
    );

  skills
    .command("show <name>")
    .description("Print a skill's file and where it lives")
    .action(
      action(
        (_ctx, name: string) => {
          const s = resolveSkill(name);
          return { ...s, text: readFileSync(join(s.path, "SKILL.md"), "utf8") };
        },
        (s) => `${dim(join(s.path, "SKILL.md"))}\n\n${s.text}`,
        { db: false },
      ),
    );

  skills
    .command("new <name>")
    .description("Create a skill of your own from a short template")
    .action(function (this: Command, name: string) {
      const json = Boolean(this.optsWithGlobals().json);
      return action(
        () => {
          const s = newSkill(name);
          return { ...s, opened: openEditor(join(s.path, "SKILL.md"), json) };
        },
        (s) => `Created ${s.name}: ${join(s.path, "SKILL.md")}`,
        { db: false },
      ).call(this);
    });

  skills
    .command("edit <name>")
    .description(
      "Edit a skill (a bundled one is copied to your folder first, so upgrades never overwrite it)",
    )
    .action(function (this: Command, name: string) {
      const json = Boolean(this.optsWithGlobals().json);
      return action(
        () => {
          const s = editSkill(name);
          return { ...s, opened: openEditor(join(s.path, "SKILL.md"), json) };
        },
        (s) =>
          [
            s.copied ? `Copied the bundled ${s.name} to your folder.` : "",
            s.opened ? `Saved ${s.name}.` : `Edit: ${join(s.path, "SKILL.md")}`,
            dim(`Changes apply the next time the skill runs. Undo: baton skills restore ${s.name}`),
          ]
            .filter(Boolean)
            .join("\n"),
        { db: false },
      ).call(this);
    });

  skills
    .command("rm <name>")
    .description("Remove a skill (your files go to the trash; bundled ones are turned off)")
    .action(
      action(
        (_ctx, name: string) => removeSkill(name),
        (r) =>
          [
            r.trashed ? `Moved your ${r.name} to ${r.trashed}` : "",
            r.disabled ? `Turned off ${r.name}.` : "",
            r.inFlows.length
              ? yellow(
                  `Still listed in flow ${r.inFlows.join(", ")}; those flows skip it until you edit them.`,
                )
              : "",
            dim(`Undo: baton skills restore ${r.name}`),
          ]
            .filter(Boolean)
            .join("\n"),
        { db: false },
      ),
    );

  skills
    .command("restore <name>")
    .description(
      "Undo: turn a skill back on, go back to the bundled version, or bring yours back from the trash",
    )
    .action(
      action(
        (_ctx, name: string) => restoreSkill(name),
        (s) => `Restored ${s.name}: ${s.restored}`,
        { db: false },
      ),
    );
}
