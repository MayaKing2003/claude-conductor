// `tandem flow`: run skills in order on a task (automatic mode), and pause, resume, stop.
import type { Command } from "commander";
import {
  activeRun,
  type Db,
  type FlowRun,
  listRuns,
  listSteps,
  mainRepoRoot,
  resolveDbPath,
  resumeFlow,
  runLine,
  startFlow,
  stopFlow,
} from "../core";
import { action, EVERYDAY, parseId, parseTask } from "./output";
import { stepLine } from "./steps";
import { colorFor, dim } from "./style";

const where = () => ({ root: mainRepoRoot(process.cwd()), dbPath: resolveDbPath() });

const STATUS_COLOR = {
  queued: "gray",
  running: "blue",
  paused: "yellow",
  done: "green",
  blocked: "red",
  stopped: "gray",
} as const;

function runSummary(db: Db, run: FlowRun): string {
  const head = `${colorFor[STATUS_COLOR[run.status]](run.status)} flow ${run.name}: ${runLine(db, run)}`;
  return run.reason ? `${head}\n  ${dim(run.reason)}` : head;
}

function statusOf(db: Db, taskId: number) {
  const run = activeRun(db, taskId) ?? listRuns(db, taskId).at(-1);
  const steps = run ? listSteps(db, taskId).filter((s) => s.runId === run.id) : [];
  return { run: run ?? null, line: run ? runLine(db, run) : null, steps };
}

export function registerFlowCommands(program: Command): void {
  const flow = program
    .command("flow")
    .helpGroup(EVERYDAY)
    .description(
      "Run skills in order on a task (automatic mode): tandem flow <task> [name], default plan → write → test → deploy",
    )
    .argument("[task]")
    .argument("[name]", "flow from your config (default: default)")
    .option("-s, --skills <list>", "comma-separated skills instead of a named flow")
    .option("-i, --input <text>", "what to build or fix (given to every step)")
    .action(function (
      this: Command,
      taskArg: string | undefined,
      name: string | undefined,
      opts: { skills?: string; input?: string },
    ) {
      if (!taskArg) {
        this.help();
        return;
      }
      return action(
        ({ db }) => {
          const taskId = parseId(taskArg);
          const r = startFlow(db, taskId, {
            name,
            skills: opts.skills
              ?.split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            input: opts.input,
            ...where(),
          });
          return { ...r, text: runSummary(db, r.run) };
        },
        (r) =>
          [
            `Started flow ${r.run.name} on #${r.run.taskId}: ${r.line}`,
            r.text,
            r.confirmed
              ? ""
              : colorFor.yellow(
                  `The agent hasn't confirmed the first step; check with \`tandem open ${r.run.taskId}\`.`,
                ),
            dim(
              `Each step starts when the last one reports done. Typing to the agent pauses it; tandem flow resume ${r.run.taskId} continues.`,
            ),
          ]
            .filter(Boolean)
            .join("\n"),
      ).call(this);
    });

  flow
    .command("status <task>")
    .description("Where the task's flow is, step by step")
    .action(
      action(
        ({ db }, taskArg: string) => {
          const s = statusOf(db, parseTask(db, taskArg));
          return { ...s, text: s.run ? runSummary(db, s.run) : null };
        },
        (s) =>
          s.run
            ? [s.text, ...s.steps.map((st) => `  ${stepLine(st)}`)].join("\n")
            : "No flow on this task. Start one: tandem flow <task>",
      ),
    );

  flow
    .command("resume <task>")
    .description("Continue a paused or blocked flow (reruns an unfinished step)")
    .action(
      action(
        ({ db }, taskArg: string) => {
          const r = resumeFlow(db, parseId(taskArg), where());
          return { ...r, text: runSummary(db, r.run) };
        },
        (r) =>
          r.finished ? `Every step was already done.\n${r.text}` : `Resumed: ${r.line}\n${r.text}`,
      ),
    );

  flow
    .command("stop <task>")
    .description("End the task's flow; the agent finishes its current step but gets no next one")
    .action(
      action(
        ({ db }, taskArg: string) => {
          const run = stopFlow(db, parseId(taskArg));
          return { run, text: runSummary(db, run) };
        },
        (r) => r.text,
      ),
    );
}
