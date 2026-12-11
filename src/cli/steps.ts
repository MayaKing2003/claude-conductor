// `tandem step` (run one skill on a task, step mode) and `tandem steps` (what ran).
import type { Command } from "commander";
import {
  createTask,
  listSteps,
  mainRepoRoot,
  type RunStepResult,
  resolveDbPath,
  runStep,
  type Step,
  shortTime,
} from "../core";
import { action, EVERYDAY, parseId, parseTask, TASKS } from "./output";
import { colorFor, dim } from "./style";
import { resolveGoalId } from "./tasks";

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
        `The agent hasn't confirmed it yet; check with \`tandem open ${id}\` (press Enter there if the line is still in its input).`,
      ),
    );
  }
  lines.push(dim(`See its progress: tandem steps ${id}`));
  return lines.join("\n");
}

/** A task title from a description: its first sentence, at most 80 characters. */
export function titleFrom(description: string): string {
  const first = description.trim().split(/(?<=[.!?])\s/)[0] ?? description;
  return first.length <= 80 ? first.replace(/[.!?]$/, "") : `${first.slice(0, 77).trimEnd()}…`;
}

export function registerStepCommands(program: Command): void {
  program
    .command("plan <description...>")
    .helpGroup(EVERYDAY)
    .description("Start new work: creates a task and starts its agent on the plan skill")
    .option("-g, --goal <id>", "goal for the task (default: the only goal)")
    .option("-p, --parent <id>", "make it a subtask of this task")
    .action(function (this: Command, words: string[], opts: { goal?: string; parent?: string }) {
      return action(
        ({ db }) => {
          const description = words.join(" ").trim();
          const parentTaskId = opts.parent ? parseId(opts.parent) : undefined;
          const task = createTask(db, {
            goalId: resolveGoalId(db, opts.goal ? parseId(opts.goal) : undefined),
            title: titleFrom(description),
            instructions: description,
            parentTaskId,
          });
          return runStep(db, task.id, "plan", description, {
            root: mainRepoRoot(process.cwd()),
            dbPath: resolveDbPath(),
          });
        },
        (r) =>
          `Created #${r.step.taskId} and ${runText(r).replace(/^Started #\d+'s agent /, "started its agent ")}`,
      ).call(this);
    });

  program
    .command("step <task> <skill> [input...]")
    .helpGroup(EVERYDAY)
    .description(
      "Run one skill on a task (step mode): types /tandem:<skill> into its agent, starting one if needed",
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
        ({ db }, taskArg: string) => listSteps(db, parseTask(db, taskArg)),
        (steps) =>
          steps.length
            ? steps.map(stepLine).join("\n")
            : "No steps yet. Run one with `tandem step <task> <skill>`.",
      ),
    );
}
