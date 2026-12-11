// `tandem hook <Event>`: entry point for Claude Code hooks. Always exits 0.
import type { Command } from "commander";
import { openDb } from "../core";
import { type HookInput, handleHook, isHookEvent, logHookError } from "../hooks";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export function registerHookCommand(program: Command): void {
  program
    .command("hook <event>", { hidden: true })
    .description("Handle a Claude Code hook event (stdin: hook JSON)")
    .action(async (event: string) => {
      const sessionId = process.env.TAM_SESSION_ID;
      const dbPath = process.env.TAM_DB;
      if (!sessionId || !dbPath) return; // not a tam-managed session
      try {
        if (!isHookEvent(event)) throw new Error(`unknown hook event: ${event}`);
        const raw = await readStdin();
        const input = (raw.trim() ? JSON.parse(raw) : {}) as HookInput;
        const db = openDb(dbPath);
        try {
          const out = handleHook(db, sessionId, event, input);
          if (out?.text !== undefined) process.stdout.write(out.text);
          else if (out) process.stdout.write(JSON.stringify(out));
        } finally {
          db.close();
        }
      } catch (err) {
        logHookError(dbPath, event, err);
      }
    });
}
