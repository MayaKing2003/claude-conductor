// Core library: database access, task/session operations, worktrees, context briefs.
// Shared by the CLI, hook handlers, MCP server, and sidebar. Every operation takes the
// open Db as its first argument and throws TamError on failure.

export const VERSION = "1.0.0";

export * from "./agents";
export * from "./brief";
export * from "./bugs";
export * from "./chains";
export * from "./checkpoints";
export * from "./chunks";
export * from "./config";
export { type Db, migrate, openDb, openRepoDb, resolveDbPath } from "./db";
export * from "./delegate";
export * from "./drift";
export * from "./errors";
export * from "./flows";
export * from "./git";
export * from "./handoffs";
export * from "./history";
export * from "./land";
export * from "./launch";
export * from "./leases";
export * from "./notify";
export * from "./recap";
export * from "./rollover";
export * from "./schema";
export * from "./sessions";
export * from "./skills";
export * from "./status";
export * from "./steps";
export * from "./style";
export * from "./switch";
export * from "./tasks";
export * from "./tmux";
export * from "./tracker";
export * from "./types";
export * from "./verify";
export * from "./views";
export * from "./why";
export * from "./workspace";
export * from "./worktree";
