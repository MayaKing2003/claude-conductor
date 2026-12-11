// The bug log: the bigger bugs the test skill fixed (or gave up on), saved when the `bugs`
// setting is on, so patterns across them can improve the skills. One JSON line per bug in
// the user's config folder, across repos, pruned to a 90-day, 200-entry window.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { configDir, readSettings } from "./config";
import { compareGuidelines } from "./style";

export const MAX_BUG_AGE_DAYS = 90;
export const MAX_BUGS = 200;
const MAX_FIELD = 500;

/** The test skill's error sweep, plus the logic review and tests. */
export const BUG_CATEGORIES = [
  "logic",
  "types-cli",
  "boundaries",
  "missing-values",
  "failure-paths",
  "concurrency",
  "security",
  "dependencies",
  "duplication",
  "tests",
  "other",
] as const;
/** The step that should have caught it. */
export const MISSED_BY = ["plan", "write", "test", "review", "unknown"] as const;

const text = z
  .string()
  .trim()
  .min(1)
  .transform((s) => (s.length > MAX_FIELD ? `${s.slice(0, MAX_FIELD - 1)}…` : s));

export const BugInput = z.object({
  title: text,
  category: z.enum(BUG_CATEGORIES),
  symptom: text,
  rootCause: text,
  fix: text,
  attempts: z.number().int().min(1).max(100),
  missedBy: z.enum(MISSED_BY),
  lesson: text,
});
export type BugInput = z.input<typeof BugInput>;

export interface Bug extends z.infer<typeof BugInput> {
  at: string;
  repo: string;
  taskId: number | null;
  skill: string | null;
}

export const bugLogPath = () => join(configDir(), "bugs.jsonl");

const inWindow = (r: Bug, now: number) => now - Date.parse(r.at) <= MAX_BUG_AGE_DAYS * 86_400_000;

/** Every parseable entry in the file, oldest first (torn or hand-broken lines are skipped). */
function readAll(file: string): { bugs: Bug[]; lines: number } {
  if (!existsSync(file)) return { bugs: [], lines: 0 };
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const bugs: Bug[] = [];
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as unknown;
      // a line must be a whole entry: a hand-edited one missing fields would break patterns
      if (BugInput.safeParse(r).success && typeof (r as Bug).at === "string") bugs.push(r as Bug);
    } catch {
      // skip it
    }
  }
  return { bugs, lines: lines.length };
}

/** Logged bugs in the window, oldest first. Reading never rewrites the file. */
export function readBugs(now = Date.now()): Bug[] {
  return readAll(bugLogPath())
    .bugs.filter((r) => inWindow(r, now))
    .slice(-MAX_BUGS);
}

/**
 * Drop entries outside the window. Only once the file is well past the limit or its oldest
 * entry has aged out, so most logs are a plain append; the rewrite is atomic (rename).
 */
function prune(now: number): void {
  const file = bugLogPath();
  const size = statSync(file).size;
  const { bugs, lines } = readAll(file);
  const aged = bugs.length > 0 && !inWindow(bugs[0] as Bug, now);
  if (!aged && lines <= MAX_BUGS + PRUNE_SLACK) return;
  const kept = bugs.filter((r) => inWindow(r, now)).slice(-MAX_BUGS);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, kept.map((r) => `${JSON.stringify(r)}\n`).join(""));
  // another agent may have appended since the read: carry its lines over before replacing
  const added = readFileSync(file).subarray(size);
  if (added.length) appendFileSync(tmp, added);
  renameSync(tmp, file);
}

/** How far past MAX_BUGS the file may grow before it's trimmed. */
const PRUNE_SLACK = 50;

export type LogBugResult = { saved: true; bug: Bug } | { saved: false; reason: string };

/** Log a bug, if the bug log is on. */
export function logBug(
  input: BugInput,
  meta: { repo: string; taskId?: number; skill?: string },
  now = new Date(),
): LogBugResult {
  if (!readSettings().bugs) {
    return { saved: false, reason: "the bug log is off (tandem toggle bugs turns it on)" };
  }
  const bug: Bug = {
    ...BugInput.parse(input),
    at: now.toISOString(),
    repo: meta.repo,
    taskId: meta.taskId ?? null,
    skill: meta.skill ?? null,
  };
  appendFileSync(bugLogPath(), `${JSON.stringify(bug)}\n`);
  prune(now.getTime());
  return { saved: true, bug };
}

export interface Tally {
  key: string;
  count: number;
}

export interface Patterns {
  total: number;
  since: string | null;
  byCategory: Tally[];
  byMissedBy: Tally[];
  byRepo: Tally[];
  /** Average fix attempts. */
  attempts: number;
  /** Lessons, similar ones merged, most repeated first. */
  lessons: { text: string; count: number; categories: string[] }[];
}

const tally = (keys: string[]): Tally[] =>
  [...keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>())]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

/** What logged bugs have in common: where they come from and what keeps being learned. */
export function findPatterns(bugs: Bug[]): Patterns {
  const lessons: Patterns["lessons"] = [];
  for (const r of bugs) {
    const same = lessons.find((l) => compareGuidelines(l.text, r.lesson) === "duplicate");
    if (same) {
      same.count++;
      if (!same.categories.includes(r.category)) same.categories.push(r.category);
    } else lessons.push({ text: r.lesson, count: 1, categories: [r.category] });
  }
  return {
    total: bugs.length,
    since: bugs[0]?.at ?? null,
    byCategory: tally(bugs.map((r) => r.category)),
    byMissedBy: tally(bugs.map((r) => r.missedBy)),
    byRepo: tally(bugs.map((r) => r.repo)),
    attempts: bugs.length
      ? Math.round((bugs.reduce((n, r) => n + r.attempts, 0) / bugs.length) * 10) / 10
      : 0,
    lessons: lessons.sort((a, b) => b.count - a.count),
  };
}
