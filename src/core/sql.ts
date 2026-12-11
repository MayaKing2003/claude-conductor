// Small helpers shared by the core operation modules.
import { TamError } from "./errors";

export const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** better-sqlite3 error code, e.g. SQLITE_CONSTRAINT_UNIQUE, if `err` is a SQLite error. */
export function sqliteCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : undefined;
}

export function notFound(what: string, id: number | string): TamError {
  return new TamError("NOT_FOUND", `${what} ${id} not found`, `run \`tandem list\` to see ids`);
}

export const parseJsonArray = <T = string>(text: string): T[] => JSON.parse(text) as T[];
