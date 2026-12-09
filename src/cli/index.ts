// `tam` command-line interface.
import { Command, Help } from "commander";
import { VERSION } from "../core/index";
import { registerHookCommand } from "./hook";
import { registerSessionCommands } from "./sessions";
import { registerTaskCommands } from "./tasks";
import { openWorkspace, registerMcpCommand, registerUiCommands } from "./ui";

export function buildProgram(): Command {
  const program = new Command()
    .name("tam")
    .description(
      "Task manager for Claude Code agents: tasks keep their context across sessions.\nRun `tam` on its own to open the workspace.",
    )
    .version(VERSION)
    .option("--json", "machine-readable output (errors too)")
    // `tam` alone opens the workspace; anything unrecognized is still an error.
    .action(function (this: Command) {
      if (this.args.length) {
        this.error(`error: unknown command '${this.args[0]}' (see tam --help)`);
      }
      openWorkspace({ attach: true });
    });
  registerUiCommands(program); // first, so "Everyday" is the first help section
  registerTaskCommands(program);
  registerSessionCommands(program);
  registerHookCommand(program);
  registerMcpCommand(program);
  // Only now: subcommands copy this setting when they're created, and they must keep
  // rejecting extra arguments. The root needs it so its action can name the unknown word.
  program.allowExcessArguments(true);
  // Help lists commands in registration order; show the everyday ones in the order you use them.
  const order = ["ui", "new", "list", "open", "show", "history", "recap", "done"];
  const rank = (c: Command) => {
    const i = order.indexOf(c.name());
    return i === -1 ? order.length : i;
  };
  program.configureHelp({
    visibleCommands: (cmd) => new Help().visibleCommands(cmd).sort((a, b) => rank(a) - rank(b)),
  });
  return program;
}

export async function main(argv: string[]): Promise<void> {
  await buildProgram().parseAsync(argv);
}
