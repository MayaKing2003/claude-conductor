// Verified checkpoints: tam re-runs the verification commands an agent recorded in its
// latest checkpoint, in the task's checkout, and keeps what actually happened. A claim of
// "passed" that now fails marks the checkpoint contradicted, which the next agent's brief
// and the sidebar both show. Runs only when someone asks (`tandem verify`): the commands
// come from the agent's record, so tam never runs them on its own.
import { spawnSync } from "node:child_process";
import { getLatestCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { TamError } from "./errors";
import { gitState } from "./git";
import { mainRepoRoot } from "./launch";
import { parseJsonArray } from "./sql";
import { getTask } from "./tasks";
import type { Checkpoint, VerificationItem } from "./types";

export type RunResult = "passed" | "failed" | "timed_out";
export type Verdict = "verified" | "contradicted";

export interface CommandRun {
  command: string;
  /** What the agent said happened. */
  claimed: VerificationItem["result"];
  result: RunResult;
  exitCode: number | null;
  durationMs: number;
  /** The last lines of combined output. */
  output: string;
}

export interface Verification {
  id: number;
  checkpointId: number;
  taskId: number;
  verdict: Verdict;
  results: CommandRun[];
  git: { commit: string | null; dirty: boolean | null };
  ranAt: string;
}

export const DEFAULT_VERIFY_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL = 2000;

/** Recorded commands worth re-running: the ones the agent claims it actually ran. */
export function commandsToVerify(cp: Checkpoint): VerificationItem[] {
  return cp.verification.filter((v) => v.result !== "not_run");
}

/** Contradicted when anything the agent said passed doesn't pass now. */
export function verdictOf(runs: CommandRun[]): Verdict {
  return runs.some((r) => r.claimed === "passed" && r.result !== "passed")
    ? "contradicted"
    : "verified";
}

function runOne(item: VerificationItem, cwd: string, timeoutMs: number): CommandRun {
  const started = Date.now();
  const r = spawnSync(process.env.SHELL || "/bin/sh", ["-c", item.command], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, CI: process.env.CI ?? "1" },
  });
  const timedOut = r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd();
  return {
    command: item.command,
    claimed: item.result,
    result: timedOut ? "timed_out" : r.status === 0 ? "passed" : "failed",
    exitCode: r.status,
    durationMs: Date.now() - started,
    output: output.length > OUTPUT_TAIL ? `…${output.slice(-OUTPUT_TAIL)}` : output,
  };
}

/** Where a task's code lives: its worktree, or the main checkout. */
export function taskCheckout(db: Db, taskId: number, cwd: string): string {
  return getTask(db, taskId).worktreePath ?? mainRepoRoot(cwd);
}

export interface VerifyOptions {
  /** Directory to resolve the main checkout from (default: process.cwd()). */
  cwd?: string;
  /** Per command. */
  timeoutMs?: number;
  /** Called before each command runs, e.g. to print progress. */
  onStart?: (item: VerificationItem, index: number, total: number) => void;
}

/** Re-run the latest checkpoint's verification commands and record the outcome. */
export function verifyTask(db: Db, taskId: number, opts: VerifyOptions = {}): Verification {
  const cp = getLatestCheckpoint(db, taskId);
  if (!cp) {
    throw new TamError("NOT_FOUND", `task #${taskId} has no checkpoint to verify`);
  }
  const items = commandsToVerify(cp);
  if (items.length === 0) {
    throw new TamError(
      "INVALID_INPUT",
      `task #${taskId}'s latest checkpoint lists no commands that were run`,
      "ask the agent to record its test commands in save_checkpoint's verification",
    );
  }
  const where = taskCheckout(db, taskId, opts.cwd ?? process.cwd());
  const git = gitState(where);
  const timeout = opts.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;
  const results = items.map((item, i) => {
    opts.onStart?.(item, i, items.length);
    return runOne(item, where, timeout);
  });
  const verdict = verdictOf(results);
  const row = db
    .prepare(
      `INSERT INTO verifications (checkpoint_id, task_id, verdict, results, git_commit, git_dirty)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id, ran_at`,
    )
    .get(
      cp.id,
      taskId,
      verdict,
      JSON.stringify(results),
      git.commit,
      git.dirty === null ? null : Number(git.dirty),
    ) as { id: number; ran_at: string };
  return {
    id: row.id,
    checkpointId: cp.id,
    taskId,
    verdict,
    results,
    git: { commit: git.commit, dirty: git.dirty },
    ranAt: row.ran_at,
  };
}

interface VerificationRow {
  id: number;
  checkpoint_id: number;
  task_id: number;
  verdict: Verdict;
  results: string;
  git_commit: string | null;
  git_dirty: number | null;
  ran_at: string;
}

const fromRow = (r: VerificationRow): Verification => ({
  id: r.id,
  checkpointId: r.checkpoint_id,
  taskId: r.task_id,
  verdict: r.verdict,
  results: parseJsonArray<CommandRun>(r.results),
  git: { commit: r.git_commit, dirty: r.git_dirty === null ? null : r.git_dirty === 1 },
  ranAt: r.ran_at,
});

/** Every verification run for a task, oldest first. */
export function listVerifications(db: Db, taskId: number): Verification[] {
  return (
    db
      .prepare("SELECT * FROM verifications WHERE task_id = ? ORDER BY ran_at, id")
      .all(taskId) as VerificationRow[]
  ).map(fromRow);
}

/** The most recent run against this checkpoint, if any. */
export function latestVerification(db: Db, checkpointId: number): Verification | undefined {
  const r = db
    .prepare("SELECT * FROM verifications WHERE checkpoint_id = ? ORDER BY id DESC LIMIT 1")
    .get(checkpointId) as VerificationRow | undefined;
  return r ? fromRow(r) : undefined;
}

/** "2/3 claims held" style summary, e.g. for the history timeline. */
export function verificationText(v: Verification): string {
  const held = v.results.filter((r) => r.claimed === r.result).length;
  const bad = v.results.filter((r) => r.claimed === "passed" && r.result !== "passed");
  return v.verdict === "verified"
    ? `verified: ${held}/${v.results.length} recorded results reproduced`
    : `contradicted: ${bad.map((r) => `\`${r.command}\` ${r.result.replace("_", " ")}`).join(", ")} (claimed passed)`;
}

/** Lines for the agent's brief when tam's re-run disagrees with the checkpoint. */
export function verificationBrief(v: Verification): string[] {
  const lines = [`## Tandem re-ran the verification (${v.ranAt}): ${v.verdict}`];
  for (const r of v.results) {
    const note =
      r.claimed !== r.result ? ` — the checkpoint said ${r.claimed.replace("_", " ")}` : "";
    lines.push(`- \`${r.command}\`: ${r.result.replace("_", " ")}${note}`);
  }
  if (v.verdict === "contradicted") {
    lines.push("Don't rely on the checkpoint's claims above; re-check before continuing.");
  }
  return lines;
}
