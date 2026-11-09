// `tam ui` and `tam sidebar`.
import type { Command } from "commander";
import { attachWorkspace, ensureWorkspace, mainRepoRoot, toTamError } from "../core";

export function registerUiCommands(program: Command): void {
  program
    .command("ui")
    .description("Open the tmux workspace: sidebar on the left, the selected agent on the right")
    .option("--no-attach", "set up the workspace without attaching")
    .action((opts: { attach: boolean }) => {
      try {
        const name = ensureWorkspace(mainRepoRoot(process.cwd()));
        if (opts.attach) attachWorkspace(name);
        else process.stdout.write(`${name}\n`);
      } catch (err) {
        const e = toTamError(err);
        process.stderr.write(`error [${e.code}]: ${e.message}\n`);
        if (e.hint) process.stderr.write(`  hint: ${e.hint}\n`);
        process.exitCode = 1;
      }
    });

  program
    .command("sidebar", { hidden: true })
    .description("Run the sidebar (inside the workspace's main window)")
    .action(async () => {
      const { runSidebar } = await import("../sidebar");
      await runSidebar();
    });
}

export function registerMcpCommand(program: Command): void {
  program
    .command("mcp", { hidden: true })
    .description("Run the agent-facing MCP server over stdio (started by Claude Code)")
    .action(async () => {
      try {
        const { runMcpServer } = await import("../mcp");
        await runMcpServer();
      } catch (err) {
        const e = toTamError(err);
        process.stderr.write(`tam mcp: [${e.code}] ${e.message}\n`);
        process.exitCode = 1;
      }
    });
}
