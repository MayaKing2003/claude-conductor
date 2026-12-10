// `baton step` (run one skill on a task, step mode) and `baton steps` (what ran).
import type { Command } from "commander";
import {
  listSteps,
  mainRepoRoot,
  type RunStepResult,
  resolveDbPath,
  runStep,
  type Step,
  shortTime,
} from "../core";
import { action, EVERYDAY, parseId, TASKS } from "./output";
import { colorFor, dim } from "./style";

const STATUS_COLOR = {
  sent: "gray",
  running: "blue",
  done: "green",
  blocked: "red",
  abandoned: "gray",
} as const;

export function stepLine(s: Step): string {
  const status = colorFor[STATUS_COLOR[s.status]](s.status.padEnd(9));
  const what = `${s.skill}${s.input ? ` ${dim(s.input)}` : ""}`;
  const mode = s.mode === "auto" ? dim(" (auto)") : "";
  const tail = [s.summary, s.output ? dim(`→ ${s.output}`) : ""].filter(Boolean).join(" ");
  return `${dim(shortTime(s.createdAt))} ${status} ${what}${mode}${tail ? `  ${tail}` : ""}`;
}

function runText(r: RunStepResult): string {
  const id = r.step.taskId;
  const how = r.launched
    ? `Started #${id}'s agent ${r.resumed ? "(continuing its conversation) " : ""}with`
    : `Typed into #${id}'s agent:`;
  const lines = [`${how} ${r.line}`];
  if (!r.confirmed) {
    lines.push(
      colorFor.yellow(
        `The agent hasn't confirmed it yet; check with \`baton open ${id}\` (press Enter there if the line is still in its input).`,
      ),
    );
  }
  lines.push(dim(`See its progress: baton steps ${id}`));
  return lines.join("\n");
}

export function registerStepCommands(program: Command): void {
  program
    .command("step <task> <skill> [input...]")
    .helpGroup(EVERYDAY)
    .description(
      "Run one skill on a task (step mode): types /baton:<skill> into its agent, starting one if needed",
    )
    .action(
      action(
        ({ db }, taskArg: string, skill: string, input: string[] = []) =>
          runStep(db, parseId(taskArg), skill, input.join(" "), {
            root: mainRepoRoot(process.cwd()),
            dbPath: resolveDbPath(),
          }),
        runText,
      ),
    );

  program
    .command("steps <task>")
    .helpGroup(TASKS)
    .description("The skill steps run on a task, oldest first")
    .action(
      action(
        ({ db }, taskArg: string) => listSteps(db, parseId(taskArg)),
        (steps) =>
          steps.length
            ? steps.map(stepLine).join("\n")
            : "No steps yet. Run one with `baton step <task> <skill>`.",
      ),
    );
}
