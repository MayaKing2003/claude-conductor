// Delegating a subtask to a child agent in its own worktree.
import type { Db } from "./db";
import { TamError } from "./errors";
import { launchSession, mainRepoRoot } from "./launch";
import { createTask, getTask } from "./tasks";
import { createWorktree } from "./worktree";

export interface DelegateInput {
  parentTaskId: number;
  title: string;
  instructions: string;
  relevantFiles?: string[];
  baseRef?: string;
  /** Where the parent agent works (its worktree or the main checkout). */
  parentCwd: string;
  dbPath: string;
}

export interface DelegateResult {
  childTaskId: number;
  sessionId: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  warnings: string[];
}

export const childKickoff = (title: string) =>
  `Start on your delegated tam task "${title}". Your instructions are in the tam task brief above; work in this worktree, commit as you go, and call submit_handoff when done or blocked.`;

/** Create a child task + worktree and launch its agent in a hidden pane. */
export function delegateTask(db: Db, input: DelegateInput): DelegateResult {
  const parent = getTask(db, input.parentTaskId);
  if (parent.lifecycle !== "open") {
    throw new TamError("NOT_OPEN", `parent task #${parent.id} is ${parent.lifecycle}`);
  }
  const files = input.relevantFiles?.filter(Boolean) ?? [];
  const instructions = [
    input.instructions.trim(),
    files.length ? `\nRelevant files:\n${files.map((f) => `- ${f}`).join("\n")}` : "",
  ].join("");
  const child = createTask(db, {
    goalId: parent.goalId,
    parentTaskId: parent.id,
    title: input.title,
    instructions,
  });
  const wt = createWorktree(db, child.id, { parentCwd: input.parentCwd, baseRef: input.baseRef });
  const { session } = launchSession(db, child.id, {
    root: mainRepoRoot(input.parentCwd),
    dbPath: input.dbPath,
    initialPrompt: childKickoff(child.title),
  });
  return {
    childTaskId: child.id,
    sessionId: session.id,
    worktreePath: wt.path,
    branch: wt.branch,
    baseRef: wt.baseRef,
    warnings: wt.warnings,
  };
}
