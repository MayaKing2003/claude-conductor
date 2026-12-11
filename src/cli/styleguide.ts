// `tandem style`: the repo's style guide that the write skill follows.
import { execFileSync } from "node:child_process";
import type { Command } from "commander";
import {
  addGuideline,
  checkStyle,
  type DocMode,
  initStyle,
  mainRepoRoot,
  readStyle,
  resolveDbPath,
  runStep,
  type StyleCheck,
  setDocMode,
} from "../core";
import { openEditor } from "./editor";
import { action, parseId, TASKS } from "./output";
import { colorFor, dim } from "./style";

/** The checkout you're in: a task's worktree has its own guide, the one its brief reads. */
function root(): string {
  const cwd = process.cwd();
  mainRepoRoot(cwd); // NOT_A_REPO outside git
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
}

function checkText(c: StyleCheck): string {
  const lines = [
    `${c.path}`,
    `  ${c.guidelines} guidelines, ${c.lines} lines · documentation mode: ${c.mode ?? "not set"}`,
  ];
  if (c.tooLong)
    lines.push(
      colorFor.yellow(
        "  Over the limit (60 guidelines / 200 lines): agents follow long guides less well. Merge or remove some.",
      ),
    );
  for (const i of c.issues) {
    lines.push(
      colorFor.yellow(
        `  ${i.kind === "duplicate" ? "Same rule twice" : "May contradict"}: line ${i.a.line} and line ${i.b.line}`,
      ),
      dim(`    ${i.a.text}`),
      dim(`    ${i.b.text}`),
    );
  }
  if (!c.tooLong && c.issues.length === 0)
    lines.push(colorFor.green("  No duplicates or contradictions found."));
  return lines.join("\n");
}

export function registerStyleCommands(program: Command): void {
  const style = program
    .command("style")
    .helpGroup(TASKS)
    .description("The repo's style guide (.tandem/style.md) that agents follow when writing code")
    .action(
      action(
        () => {
          const g = readStyle(root());
          return g ? checkStyle(root()) : null;
        },
        (c) =>
          c
            ? `${checkText(c)}\n${dim('Edit: tandem style edit · add: tandem style add "…" · mode: tandem style docs humans|agents')}`
            : `No style guide yet. Create one: tandem style init`,
      ),
    );

  style
    .command("init")
    .description(
      "Create .tandem/style.md from the starter guide (yours in ~/.config/tandem/style.md, else Tandem's)",
    )
    .option("--docs <mode>", "documentation mode: humans (default) or agents")
    .action(
      action(
        (_ctx, opts: { docs?: DocMode }) => initStyle(root(), opts.docs),
        (r) =>
          r.created
            ? `Created ${r.path} from ${r.from}\n${dim("Commit it so everyone's agents use it. Fill in the Glossary and Enforced sections.")}`
            : `${r.path} already exists`,
      ),
    );

  style
    .command("add <guideline...>")
    .description(
      "Add one guideline (refuses duplicates, likely contradictions, and a guide that's too long)",
    )
    .option("-s, --section <name>", "section to add it to", "Misc")
    .option("-f, --force", "add it anyway")
    .action(
      action(
        (_ctx, words: string[], opts: { section: string; force?: boolean }) =>
          addGuideline(root(), words.join(" "), opts),
        (r) => `Added to ${r.added.section} (line ${r.added.line}): ${r.added.text}`,
      ),
    );

  style
    .command("docs <mode>")
    .description(
      "Switch documentation mode: humans (few comments) or agents (contracts, intent, why)",
    )
    .action(
      action(
        (_ctx, mode: DocMode) => setDocMode(root(), mode),
        (g) =>
          `Documentation mode: ${g.mode}. ${
            g.mode === "agents"
              ? "Agents will document contracts, intent vs behavior, and why."
              : "Agents will comment only what the code can't show."
          }`,
      ),
    );

  style
    .command("learn <task>")
    .description(
      "Have the task's agent study the codebase and add the conventions it follows to the guide",
    )
    .action(
      action(
        ({ db }, id: string) =>
          runStep(db, parseId(id), "research", "style", {
            root: root(),
            dbPath: resolveDbPath(),
          }),
        (r) =>
          `Sent the research skill to #${r.step.taskId} (${r.line}). It adds guidelines with \`tandem style add\` and reports where the code disagrees with the guide.`,
      ),
    );

  style
    .command("check")
    .description("Look for duplicate or contradicting guidelines and a guide that's grown too long")
    .action(action(() => checkStyle(root()), checkText));

  style
    .command("edit")
    .description("Open the style guide in $VISUAL / $EDITOR")
    .action(
      action(
        (ctx) => {
          const path = initStyle(root()).path;
          const opened = openEditor(path, ctx.json);
          return { path, opened, check: checkStyle(root()) };
        },
        (r) => (r.opened ? checkText(r.check) : `Edit ${r.path}`),
      ),
    );
}
