// `tam` command-line interface.
import { Command } from "commander";
import { VERSION } from "../core/index";
import { registerHookCommand } from "./hook";
import { registerSessionCommands } from "./sessions";
import { registerTaskCommands } from "./tasks";

export function buildProgram(): Command {
  const program = new Command()
    .name("tam")
    .description("Terminal agent task manager for Claude Code sessions")
    .version(VERSION)
    .option("--json", "machine-readable output (errors too)");
  registerTaskCommands(program);
  registerSessionCommands(program);
  registerHookCommand(program);
  return program;
}

export async function main(argv: string[]): Promise<void> {
  await buildProgram().parseAsync(argv);
}
