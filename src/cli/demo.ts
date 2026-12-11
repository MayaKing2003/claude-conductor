// `tandem demo`: build the sample project at four save points for a quick demo.
import type { Command } from "commander";
import { TamError } from "../core";
import { buildDemo, defaultDemoDir, STAGES, type Stage } from "../demo/build";
import { action, MORE } from "./output";
import { bold, dim } from "./style";

export function registerDemoCommand(program: Command): void {
  program
    .command("demo")
    .helpGroup(MORE)
    .description(
      "Build a sample project at four save points (just started, halfway, finished, all four skills run) to demo Tandem",
    )
    .option("-d, --dir <path>", "where to build them", defaultDemoDir())
    .option("-s, --stage <n>", "rebuild only this stage (1-4)")
    .option("--no-agents", "skip the scripted agent panes in the halfway project")
    .action(function (this: Command, opts: { dir: string; stage?: string; agents: boolean }) {
      return action(
        () => {
          const stage = opts.stage === undefined ? undefined : Number(opts.stage);
          if (stage !== undefined && ![1, 2, 3, 4].includes(stage)) {
            throw new TamError("INVALID_INPUT", `--stage must be 1-4, not ${opts.stage}`);
          }
          return buildDemo({
            dir: opts.dir,
            stages: stage ? [stage as Stage] : undefined,
            agents: opts.agents,
          });
        },
        (projects) =>
          [
            bold("Demo projects ready:"),
            ...projects.map((p) => `  ${p.stage}. ${STAGES[p.stage - 1]}  ${dim(p.path)}`),
            "",
            `Open one:  ${bold(`cd ${projects[0]?.path} && tandem`)}`,
            dim(
              "Switch: q leaves the sidebar, then cd to another and run tandem (or run tandem from any pane).",
            ),
            dim(
              "Rebuild any time: tandem demo (or tandem demo --stage 2) resets them to their save points.",
            ),
          ].join("\n"),
        { db: false },
      ).call(this);
    });
}
