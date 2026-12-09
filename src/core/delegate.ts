// Delegating a subtask to a child agent in its own worktree.
import { addDependency, startReadyTasks } from "./chains";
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
  /** Sibling subtasks to wait for: the child starts when they all complete. */
  after?: number[];
}

export interface DelegateResult {
  childTaskId: number;
  /** Null while the child waits for its `after` siblings. */
  sessionId: string | null;
  worktreePath: string | null;
  branch: string | null;
  baseRef: string | null;
  warnings: string[];
  /** Siblings it is still waiting for. */
  waitsFor?: number[];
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
  const after = [...new Set(input.after ?? [])];
  for (const id of after) {
    if (getTask(db, id).parentTaskId !== parent.id) {
      throw new TamError(
        "INVALID_INPUT",
        `#${id} isn't one of your subtasks`,
        "after takes ids from your earlier delegate_task results",
      );
    }
  }
  const child = createTask(db, {
    goalId: parent.goalId,
    parentTaskId: parent.id,
    title: input.title,
    instructions,
  });
  if (after.length) {
    // wait for those siblings; the worktree and agent come when they finish (chains.ts)
    for (const id of after) addDependency(db, child.id, id, { worktree: true });
    const started = startReadyTasks(db, {
      root: mainRepoRoot(input.parentCwd),
      dbPath: input.dbPath,
    });
    const now = started.find((s) => s.taskId === child.id);
    if (now?.error) throw new TamError("INTERNAL", now.error);
    const t = getTask(db, child.id);
    return {
      childTaskId: child.id,
      sessionId: now?.sessionId ?? null,
      worktreePath: t.worktreePath,
      branch: t.branch,
      baseRef: t.baseRef,
      warnings: now
        ? []
        : [
            `waits for ${after.map((id) => `#${id}`).join(", ")}; it starts by itself when they hand back completed results`,
          ],
      waitsFor: now ? [] : after,
    };
  }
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
