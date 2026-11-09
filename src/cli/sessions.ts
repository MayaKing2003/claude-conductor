// `tam start` and `tam session ...`.
import type { Command } from "commander";
import {
  endSession,
  getTask,
  launchSession,
  listSessions,
  mainRepoRoot,
  resolveDbPath,
  switchToTask,
} from "../core";
import { action, parseId } from "./output";

export function registerSessionCommands(program: Command): void {
  program
    .command("start <task>")
    .description("Start an agent session for a task in the tmux workspace")
    .action(
      action(
        ({ db }, taskArg: string) => {
          const taskId = parseId(taskArg);
          const r = launchSession(db, taskId, {
            dbPath: resolveDbPath(),
            root: mainRepoRoot(process.cwd()),
          });
          return { ...r, task: getTask(db, taskId) };
        },
        (r) =>
          [
            `Started session ${r.session.id} for task #${r.task.id} (pane ${r.paneId})`,
            `  view it: tmux attach -t ${r.tmuxSession}`,
          ].join("\n"),
      ),
    );

  program
    .command("switch <task>")
    .description("Bring a task's agent into view in the workspace")
    .option("-s, --start", "start a session if the task has none")
    .action(function (this: Command, taskArg: string, opts: { start?: boolean }) {
      return action(
        ({ db }) =>
          switchToTask(db, parseId(taskArg), {
            root: mainRepoRoot(process.cwd()),
            dbPath: resolveDbPath(),
            start: opts.start,
          }),
        (s) => `Showing task #${s.taskId} (pane ${s.tmuxPane})`,
      ).call(this);
    });

  const session = program.command("session").description("Inspect agent sessions");
  session
    .command("list")
    .description("List sessions (live only unless --all)")
    .option("-t, --task <id>", "only this task")
    .option("-a, --all", "include stopped sessions")
    .action(function (this: Command, opts: { task?: string; all?: boolean }) {
      return action(
        ({ db }) =>
          listSessions(db, {
            taskId: opts.task === undefined ? undefined : parseId(opts.task),
            live: !opts.all,
          }),
        (ss) =>
          ss.length
            ? ss
                .map(
                  (s) =>
                    `${s.id}  task #${s.taskId}  ${s.status}  pane ${s.tmuxPane ?? "-"}${s.exitReason ? `  (${s.exitReason})` : ""}`,
                )
                .join("\n")
            : "No sessions.",
      ).call(this);
    });

  // Internal: run in the pane after the agent process exits, however it exits.
  session
    .command("exited <session> [code]", { hidden: true })
    .description("Mark a session stopped after its agent process exits")
    .action(
      action(({ db }, id: string, code?: string) => ({
        updated: endSession(db, id, `process exited${code ? ` (code ${code})` : ""}`),
      })),
    );
}
