// The bug log: the bigger bugs the test skill fixed (or gave up on), saved when the `bugs`
// setting is on, so patterns across them can improve the skills. One JSON line per bug in
// the user's config folder, across repos, pruned to a 90-day, 200-entry window.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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

/** Logged bugs in the window, oldest first. Rewrites the file when some fell out. */
export function readBugs(now = Date.now()): Bug[] {
  const file = bugLogPath();
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const all: Bug[] = [];
  for (const line of lines) {
    try {
      all.push(JSON.parse(line) as Bug);
    } catch {
      // a torn or hand-edited line: drop it
    }
  }
  const kept = all.filter((r) => inWindow(r, now)).slice(-MAX_BUGS);
  if (kept.length !== lines.length) {
    writeFileSync(file, kept.map((r) => `${JSON.stringify(r)}\n`).join(""));
  }
  return kept;
}

export type LogBugResult = { saved: true; bug: Bug } | { saved: false; reason: string };

/** Log a bug, if the bug log is on. */
export function logBug(
  input: BugInput,
  meta: { repo: string; taskId?: number; skill?: string },
  now = new Date(),
): LogBugResult {
  if (!readSettings().bugs) {
    return { saved: false, reason: "the bug log is off (baton toggle bugs turns it on)" };
  }
  const bug: Bug = {
    ...BugInput.parse(input),
    at: now.toISOString(),
    repo: meta.repo,
    taskId: meta.taskId ?? null,
    skill: meta.skill ?? null,
  };
  appendFileSync(bugLogPath(), `${JSON.stringify(bug)}\n`);
  readBugs(now.getTime()); // prune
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
