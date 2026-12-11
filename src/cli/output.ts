// Shared plumbing for CLI commands: open the DB, print results as text or JSON, and
// turn failures into `{code, message, hint}` errors with a non-zero exit code.
import type { Command } from "commander";
import { type Db, getTask, openRepoDb, TamError, toTamError } from "../core";

export interface Ctx {
  db: Db;
  json: boolean;
}

/**
 * Wrap a command action. `fn` returns the data to print: with `--json` it's printed as
 * JSON, otherwise `text(data)` is printed (if given).
 */
export function action<A extends unknown[], T>(
  fn: (ctx: Ctx, ...args: A) => T,
  text?: (data: T) => string,
  /** false: the command works outside a repository and gets no database. */
  opts: { db?: false } = {},
) {
  return function (this: Command, ...args: A) {
    const json = Boolean(this.optsWithGlobals().json);
    let db: Db | undefined;
    try {
      if (opts.db !== false) db = openRepoDb(process.cwd());
      const data = fn({ db: db as Db, json }, ...args);
      if (json) process.stdout.write(`${JSON.stringify(data ?? null, null, 2)}\n`);
      else if (text) {
        const out = text(data);
        if (out) process.stdout.write(`${out}\n`);
      }
    } catch (err) {
      const e = toTamError(err);
      if (json) process.stdout.write(`${JSON.stringify({ error: e.toJSON() }, null, 2)}\n`);
      else {
        process.stderr.write(`error [${e.code}]: ${e.message}\n`);
        if (e.hint) process.stderr.write(`  hint: ${e.hint}\n`);
      }
      process.exitCode = 1;
    } finally {
      db?.close();
    }
  };
}

/** Parse a positive integer id argument (Commander passes strings). */
export function parseId(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new TamError("INVALID_INPUT", `invalid id: ${value}`, "ids are positive integers");
  }
  return n;
}

/** Parse a task id argument and check the task exists (NOT_FOUND otherwise). */
export function parseTask(db: Db, value: string): number {
  return getTask(db, parseId(value)).id;
}

/** Parse a positive number option such as `--limit` or `--timeout`, naming it if it's bad. */
export function parsePositive(value: string, option: string, integer = true): number {
  const n = Number(value);
  if (!(n > 0) || !Number.isFinite(n) || (integer && !Number.isInteger(n))) {
    throw new TamError(
      "INVALID_INPUT",
      `${option} must be a positive ${integer ? "whole number" : "number"}, not ${value}`,
    );
  }
  return n;
}

/** `tam --help` sections. */
export const EVERYDAY = "Everyday:";
export const TASKS = "Tasks and goals:";
export const MORE = "More:";
