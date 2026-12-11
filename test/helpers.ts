import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A throwaway git repo with one commit. Call `cleanup()` when done. */
export function tempRepo(): { dir: string; root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tam-test-")));
  const dir = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git(
    dir,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  return { dir, root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const TAM_BIN = join(import.meta.dirname, "..", "bin", "tam.mjs");

/** Run the real `tam` CLI in `cwd`. Never throws; returns the exit code and output. */
export function runTam(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
  input?: string,
): { code: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [TAM_BIN, ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** Run `tam --json ...` and parse stdout. */
export function tamJson<T = any>(cwd: string, args: string[]): { code: number; data: T } {
  const r = runTam(cwd, ["--json", ...args]);
  return { code: r.code, data: JSON.parse(r.stdout) as T };
}

/** JSON lines another process may still be appending to: skips a half-written last line. */
export function readJsonLines<T = Record<string, unknown>>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as T] : [];
      } catch {
        return [];
      }
    });
}
