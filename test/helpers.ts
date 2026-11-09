import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
