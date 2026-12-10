// `baton statusline` (Claude Code's status line in Baton's sessions) and `baton rollover`
// (started by the Stop hook). Both hidden: Baton runs them, people don't.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { contextUse, findSession, noteContext, openDb, resolveDbPath, rollSession } from "../core";
import { action } from "./output";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** The person's own status line command, in Claude Code's settings order (ours aside). */
export function ownStatusLine(projectDir: string, env = process.env): string | undefined {
  const userDir = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  for (const file of [
    join(projectDir, ".claude", "settings.local.json"),
    join(projectDir, ".claude", "settings.json"),
    join(userDir, "settings.json"),
  ]) {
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
    .description("Claude Code status line for Baton sessions: records context use (stdin: JSON)")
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
      const dir = input.workspace?.project_dir ?? input.cwd ?? process.cwd();
      const own = ownStatusLine(dir);
      if (own) {
        const r = spawnSync("sh", ["-c", own], {
          input: raw,
          encoding: "utf8",
          cwd: dir,
          timeout: 3000,
        });
        process.stdout.write(r.stdout ?? "");
        return;
      }
      const pct = use.pct === null ? "" : ` · ${Math.round(use.pct)}% context`;
      process.stdout.write(`baton${task === undefined ? "" : ` #${task}`}${pct}\n`);
    });

  program
    .command("rollover <session>", { hidden: true })
    .description("Continue a session's task in a fresh session (run by Baton's Stop hook)")
    .action(
      action(
        (_ctx, sessionId: string) => {
          const db = openDb(process.env.TAM_DB ?? resolveDbPath());
          try {
            const r = rollSession(db, sessionId, { dbPath: process.env.TAM_DB ?? resolveDbPath() });
            return { from: r.from, to: r.to.id, flowStep: r.flowStep ?? null };
          } finally {
            db.close();
          }
        },
        (r) =>
          `Rolled over ${r.from} to ${r.to}${r.flowStep ? ` (flow resumes at ${r.flowStep})` : ""}`,
        { db: false },
      ),
    );
}
