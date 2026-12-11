// Tracker bridge: tam stays local and only syncs text with GitHub, through the `gh` CLI
// (already signed in, so tam holds no tokens). Issues come in as tasks; the task's
// recap goes back out as an issue comment or as the body of a pull request.
import { execFileSync } from "node:child_process";
import type { Db } from "./db";
import { TamError } from "./errors";
import { git } from "./git";
import { buildRecap } from "./recap";
import { createTask, getTask } from "./tasks";
import type { Task } from "./types";

export type LinkKind = "issue" | "pr";

export function getLink(db: Db, taskId: number, kind: LinkKind): string | undefined {
  const r = db
    .prepare("SELECT url FROM task_links WHERE task_id = ? AND kind = ?")
    .get(taskId, kind) as { url: string } | undefined;
  return r?.url;
}

export function setLink(db: Db, taskId: number, kind: LinkKind, url: string): void {
  db.prepare(
    `INSERT INTO task_links (task_id, kind, url) VALUES (?, ?, ?)
     ON CONFLICT (task_id, kind) DO UPDATE SET url = excluded.url`,
  ).run(taskId, kind, url);
}

/** Run `gh` (TAM_GH_CMD replaces it, e.g. in tests). Returns stdout. */
export function gh(args: string[], opts: { cwd: string; input?: string }): string {
  const cmd = process.env.TAM_GH_CMD;
  try {
    return execFileSync(cmd ? "/bin/sh" : "gh", cmd ? ["-c", `${cmd} "$@"`, "gh", ...args] : args, {
      cwd: opts.cwd,
      input: opts.input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === "ENOENT") {
      throw new TamError(
        "NOT_FOUND",
        "the GitHub CLI (gh) isn't installed",
        "see https://cli.github.com, then gh auth login",
      );
    }
    throw new TamError(
      "INTERNAL",
      `gh ${args[0]} ${args[1] ?? ""} failed: ${String(e.stderr ?? "").trim() || e.message}`,
    );
  }
}

interface GhIssue {
  number: number;
  title: string;
  body: string;
  url: string;
}

export interface ImportResult {
  created: Pick<Task, "id" | "title">[];
  /** Issues already imported, by URL. */
  skipped: string[];
}

/** Turn open GitHub issues into tasks (once each), with the issue text as instructions. */
export function importIssues(
  db: Db,
  opts: { cwd: string; goalId: number; label?: string; search?: string; limit?: number },
): ImportResult {
  const args = ["issue", "list", "--state", "open", "--json", "number,title,body,url"];
  args.push("--limit", String(opts.limit ?? 30));
  if (opts.label) args.push("--label", opts.label);
  if (opts.search) args.push("--search", opts.search);
  const issues = JSON.parse(gh(args, { cwd: opts.cwd }) || "[]") as GhIssue[];
  const result: ImportResult = { created: [], skipped: [] };
  db.transaction(() => {
    for (const i of issues) {
      if (db.prepare("SELECT 1 FROM task_links WHERE kind = 'issue' AND url = ?").get(i.url)) {
        result.skipped.push(i.url);
        continue;
      }
      const t = createTask(db, {
        goalId: opts.goalId,
        title: i.title.trim().slice(0, 200) || `Issue #${i.number}`,
        instructions: [`From GitHub issue #${i.number}: ${i.url}`, "", i.body?.trim() ?? ""]
          .join("\n")
          .trim(),
      });
      setLink(db, t.id, "issue", i.url);
      result.created.push({ id: t.id, title: t.title });
    }
  }).immediate();
  return result;
}

/** Post the task's recap as a comment on the issue it came from. */
export function postRecap(db: Db, taskId: number, cwd: string): { url: string; comment: string } {
  const issue = getLink(db, taskId, "issue");
  if (!issue) {
    throw new TamError(
      "NOT_FOUND",
      `task #${taskId} isn't linked to an issue`,
      "tasks from `tandem import gh` are",
    );
  }
  const comment = gh(["issue", "comment", issue, "--body-file", "-"], {
    cwd,
    input: buildRecap(db, taskId),
  });
  return { url: issue, comment };
}

export interface PrPlan {
  branch: string;
  base: string | null;
  title: string;
  body: string;
  cwd: string;
}

/** What `tandem pr` would push and open: the task's branch, its recap as the body. */
export function planPr(db: Db, taskId: number, opts: { base?: string } = {}): PrPlan {
  const task = getTask(db, taskId);
  if (!task.branch || !task.worktreePath) {
    throw new TamError(
      "INVALID_INPUT",
      `task #${taskId} has no branch of its own`,
      "tandem pr works on subtasks with worktrees; for other work use gh pr create",
    );
  }
  const parent = task.parentTaskId === null ? undefined : getTask(db, task.parentTaskId);
  const issue = getLink(db, taskId, "issue");
  return {
    branch: task.branch,
    base: opts.base ?? parent?.branch ?? null,
    title: task.title,
    body: `${buildRecap(db, taskId)}${issue ? `\n\nCloses ${issue}` : ""}`,
    cwd: task.worktreePath,
  };
}

/** Push the task's branch and open a pull request for it. */
export function openPr(
  db: Db,
  taskId: number,
  opts: { base?: string } = {},
): PrPlan & { url: string } {
  const existing = getLink(db, taskId, "pr");
  if (existing) {
    throw new TamError("CONFLICT", `task #${taskId} already has a pull request: ${existing}`);
  }
  const plan = planPr(db, taskId, opts);
  try {
    git(plan.cwd, "push", "-u", "origin", plan.branch);
  } catch (err) {
    const e = err as { stderr?: string };
    throw new TamError("INTERNAL", `git push failed: ${String(e.stderr ?? "").trim()}`);
  }
  const args = ["pr", "create", "--head", plan.branch, "--title", plan.title, "--body-file", "-"];
  if (plan.base) args.push("--base", plan.base);
  const out = gh(args, { cwd: plan.cwd, input: plan.body });
  const url = out.split("\n").find((l) => /^https?:\/\//.test(l)) ?? out;
  setLink(db, taskId, "pr", url);
  return { ...plan, url };
}
