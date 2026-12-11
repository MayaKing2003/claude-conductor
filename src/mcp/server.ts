// MCP server exposing agent-facing tools. One server runs per agent session (stdio),
// launched by Claude Code from the per-launch --mcp-config. The task and session it acts
// for come from TAM_TASK_ID / TAM_SESSION_ID, so tools never take ids as arguments.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { z } from "zod";
import { type Db, openDb, TamError, toTamError, VERSION } from "../core";

export interface ToolContext {
  db: Db;
  dbPath: string;
  taskId: number;
  sessionId: string;
}

type Shape = Record<string, z.ZodType>;

export interface ToolDef<S extends Shape = Shape> {
  name: string;
  description: string;
  input: S;
  run: (ctx: ToolContext, args: z.infer<z.ZodObject<S>>) => unknown;
}

/** Define a tool with typed arguments. */
export const defineTool = <S extends Shape>(def: ToolDef<S>): ToolDef<S> => def;

// Tools differ in their argument shapes; the registry holds them all.
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry
type AnyToolDef = ToolDef<any>;
const tools: AnyToolDef[] = [];
/** Register tools (each feature module adds its own). */
export function registerTools(...defs: AnyToolDef[]): void {
  for (const d of defs) if (!tools.some((t) => t.name === d.name)) tools.push(d);
}

/** Read the session this server serves from the environment. */
export function contextFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<ToolContext, "db"> {
  const dbPath = env.TAM_DB;
  const taskId = Number(env.TAM_TASK_ID);
  const sessionId = env.TAM_SESSION_ID;
  if (!dbPath || !sessionId || !Number.isInteger(taskId) || taskId <= 0) {
    throw new TamError(
      "INVALID_INPUT",
      "tam MCP server needs TAM_DB, TAM_TASK_ID and TAM_SESSION_ID",
      "it is started by `tandem open`; don't run it by hand",
    );
  }
  return { dbPath, taskId, sessionId };
}

/** Build the server with every registered tool. Results and errors are JSON text. */
const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value ?? null, null, 2) }],
});

export function createServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "tandem", version: VERSION });
  for (const t of tools) {
    server.registerTool(
      t.name,
      { description: t.description, inputSchema: t.input },
      (args: unknown) => {
        try {
          return text(t.run(ctx, args as never));
        } catch (err) {
          return { isError: true, ...text({ error: toTamError(err).toJSON() }) };
        }
      },
    );
  }
  return server;
}

/** `tandem mcp`: serve over stdio until the client disconnects. */
export async function runMcpServer(): Promise<void> {
  const base = contextFromEnv();
  const db = openDb(base.dbPath);
  const server = createServer({ ...base, db });
  const transport = new StdioServerTransport();
  transport.onclose = () => db.close();
  await server.connect(transport);
}
