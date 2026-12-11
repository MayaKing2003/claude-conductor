// `tandem` command-line interface.
import { Command, Help } from "commander";
import { VERSION } from "../core/index";
import { registerDemoCommand } from "./demo";
import { registerFlowCommands } from "./flows";
import { registerHookCommand } from "./hook";
import { registerSessionCommands } from "./sessions";
import { registerSkillCommands } from "./skills";
import { registerStatusLineCommands } from "./statusline";
import { registerStepCommands } from "./steps";
import { registerStyleCommands } from "./styleguide";
import { registerTaskCommands } from "./tasks";
import { registerToggleCommands } from "./toggle";
import { openWorkspace, registerMcpCommand, registerUiCommands } from "./ui";

export function buildProgram(): Command {
  const program = new Command()
    .name("tandem")
    .description(
      "Task manager for Claude Code agents: tasks keep their context across sessions.\nRun `tandem` on its own to open the workspace.",
    )
    .version(VERSION)
    .option("--json", "machine-readable output (errors too)");
  registerUiCommands(program); // first, so "Everyday" is the first help section
  registerTaskCommands(program);
  registerSessionCommands(program);
  registerSkillCommands(program);
  registerStepCommands(program);
  registerFlowCommands(program);
  registerStyleCommands(program);
  registerToggleCommands(program);
  registerStatusLineCommands(program);
  registerHookCommand(program);
  registerMcpCommand(program);
  registerDemoCommand(program);
  // Help lists commands in registration order; show the everyday ones in the order you use them.
  const order = [
    "ui",
    "inbox",
    "plan",
    "new",
    "list",
    "open",
    "step",
    "flow",
    "show",
    "history",
    "recap",
    "verify",
    "why",
    "done",
  ];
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
  // `tandem` on its own opens the workspace. Handled here rather than as a root action, so
  // Commander keeps its `help` command and "Did you mean …?" for typos.
  if (argv.length <= 2) {
    openWorkspace({ attach: true });
    return;
  }
  await buildProgram().parseAsync(argv);
}
