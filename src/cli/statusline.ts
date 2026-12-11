// `tandem statusline` (Claude Code's status line in Tandem's sessions) and `tandem rollover`
// (started by the Stop hook). Both hidden: Tandem runs them, people don't.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import {
  contextUse,
  findSession,
  mainRepoRoot,
  noteContext,
  openDb,
  resolveDbPath,
  rollSession,
} from "../core";
import { action } from "./output";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** The person's own status line command, in Claude Code's settings order (ours aside). */
export function ownStatusLine(
  projectDir: string | undefined,
  env = process.env,
): string | undefined {
  const userDir = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const project = projectDir
    ? [
        join(projectDir, ".claude", "settings.local.json"),
        join(projectDir, ".claude", "settings.json"),
      ]
    : [];
  for (const file of [...project, join(userDir, "settings.json")]) {
    try {
      if (!existsSync(file)) continue;
      const s = JSON.parse(readFileSync(file, "utf8")) as { statusLine?: { command?: unknown } };
      if (typeof s.statusLine?.command === "string" && s.statusLine.command.trim()) {
        return s.statusLine.command;
      }
    } catch {
      // unreadable settings: try the next file
    }
  }
  return undefined;
}

export function registerStatusLineCommands(program: Command): void {
  program
    .command("statusline", { hidden: true })
    .description("Claude Code status line for Tandem sessions: records context use (stdin: JSON)")
    .action(async () => {
      const raw = await readStdin();
      let input: { cwd?: string; workspace?: { project_dir?: string } } = {};
      try {
        input = JSON.parse(raw);
      } catch {
        // print the person's line anyway
      }
      const use = contextUse(input);
      let task: number | undefined;
      const sessionId = process.env.TAM_SESSION_ID;
      const dbPath = process.env.TAM_DB;
      if (sessionId && dbPath) {
        try {
          const db = openDb(dbPath);
          try {
            noteContext(db, sessionId, use);
            task = findSession(db, sessionId)?.taskId;
          } finally {
            db.close();
          }
        } catch {
          // the status line must always print
        }
      }
      // project settings come from the main checkout only: a subtask's worktree (which its
      // agent can write) never gets to choose a command Tandem runs
      const dir = input.workspace?.project_dir ?? input.cwd ?? process.cwd();
      let root: string | undefined;
      try {
        root = mainRepoRoot(dir);
      } catch {
        root = undefined; // not a git checkout: only the person's own settings count
      }
      const own = ownStatusLine(root);
      if (own) {
        const r = spawnSync("sh", ["-c", own], {
          input: raw,
          encoding: "utf8",
          cwd: dir,
          timeout: 3000,
        });
        if (r.status === 0 && r.stdout) {
          process.stdout.write(r.stdout);
          return;
        }
        // theirs failed or timed out: show ours rather than nothing
      }
      const pct = use.pct === null ? "" : ` · ${Math.round(use.pct)}% context`;
      process.stdout.write(`tandem${task === undefined ? "" : ` #${task}`}${pct}\n`);
    });

  program
    .command("rollover <session>", { hidden: true })
    .description("Continue a session's task in a fresh session (run by Tandem's Stop hook)")
    .action(
      action(
        (_ctx, sessionId: string) => {
          const db = openDb(process.env.TAM_DB ?? resolveDbPath());
          try {
            const r = rollSession(db, sessionId, { dbPath: process.env.TAM_DB ?? resolveDbPath() });
            return {
              from: r.from,
              to: r.to?.id ?? null,
              skipped: r.skipped ?? null,
              flowStep: r.flowStep ?? null,
            };
          } finally {
            db.close();
          }
        },
        (r) =>
          r.to
            ? `Rolled over ${r.from} to ${r.to}${r.flowStep ? ` (flow goes on with ${r.flowStep})` : ""}`
            : `Didn't roll over ${r.from}: ${r.skipped}`,
        { db: false },
      ),
    );
}
