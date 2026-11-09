// `tam` command-line interface. Commands are added by task 1.1 onward.
import { Command } from "commander";
import { VERSION } from "../core/index";

export function buildProgram(): Command {
  return new Command()
    .name("tam")
    .description("Terminal agent task manager for Claude Code sessions")
    .version(VERSION);
}

export async function main(argv: string[]): Promise<void> {
  await buildProgram().parseAsync(argv);
}
