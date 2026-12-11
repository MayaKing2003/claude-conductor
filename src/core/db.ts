// Opening the shared task database.
//
// The database lives in the repository's git *common* directory, so every linked
// worktree (used for child tasks) sees the same data. Several processes touch it at
// once (sidebar, CLI, hook handlers, one MCP server per session), so we use WAL mode,
// a busy timeout, and short transactions.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { TamError } from "./errors";
import { MIGRATIONS } from "./schema";

export type Db = Database.Database;

export const DB_DIR_NAME = "tam"; // kept after the rename to Tandem so existing projects keep their data
export const DB_FILE_NAME = "tam.db";
export const BUSY_TIMEOUT_MS = 5000;

/** Absolute path to the task DB for the git repository containing `cwd`. */
export function resolveDbPath(cwd: string = process.cwd()): string {
  if (process.env.TAM_DB) return process.env.TAM_DB;
  let commonDir: string;
  try {
    commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new TamError(
      "NOT_A_REPO",
      `not inside a git repository: ${cwd}`,
      "run tandem from inside the project's git repository",
    );
  }
  return join(commonDir, DB_DIR_NAME, DB_FILE_NAME);
}

/** Open (creating if needed) the DB at `path`, apply pragmas, and run pending migrations. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

/** Apply any migrations past the DB's `user_version`, each in its own transaction. */
export function migrate(db: Db, migrations: readonly string[] = MIGRATIONS): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  if (current > migrations.length) {
    throw new Error(
      `database schema v${current} is newer than this Tandem (v${migrations.length}); upgrade Tandem`,
    );
  }
  for (let v = current; v < migrations.length; v++) {
    // BEGIN IMMEDIATE takes the write lock up front, so two processes opening a fresh
    // DB at the same time serialize here instead of both applying the migration.
    db.exec("BEGIN IMMEDIATE");
    try {
      const now = db.pragma("user_version", { simple: true }) as number;
      if (now === v) {
        db.exec(migrations[v] as string);
        db.pragma(`user_version = ${v + 1}`);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

/** Open the task DB for the repository containing `cwd`. */
export function openRepoDb(cwd: string = process.cwd()): Db {
  return openDb(resolveDbPath(cwd));
}
