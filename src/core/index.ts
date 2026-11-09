// Core library: database access, task/session operations, worktrees, context briefs.
// Shared by the CLI, hook handlers, MCP server, and sidebar.

export const VERSION = "0.1.0";

export { type Db, migrate, openDb, openRepoDb, resolveDbPath } from "./db";
export * from "./schema";
