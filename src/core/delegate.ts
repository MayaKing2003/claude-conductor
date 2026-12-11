// Delegating a subtask to a child agent in its own worktree.
import { addDependency, startReadyTasks } from "./chains";
import type { Db } from "./db";
import { TamError } from "./errors";
import { flowKickoff, queueFlow, resolveFlow, undoKickoff } from "./flows";
import { launchSession, mainRepoRoot } from "./launch";
import { createTask, getTask } from "./tasks";
import type { Session } from "./types";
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
  /** Run this flow (e.g. "default": plan, write, test, deploy) as the child's work. */
  flow?: string;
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
  `Start on your delegated tandem task "${title}". Your instructions are in the tandem task brief above; work in this worktree, commit as you go, and call submit_handoff when done or blocked.`;

/** Most child agents one parent can have running at once (waiting ones don't count). */
export const MAX_LIVE_CHILDREN = 4;

/** Create a child task + worktree and launch its agent in a hidden pane. */
export function delegateTask(db: Db, input: DelegateInput): DelegateResult {
  const parent = getTask(db, input.parentTaskId);
  if (parent.lifecycle !== "open") {
    throw new TamError("NOT_OPEN", `parent task #${parent.id} is ${parent.lifecycle}`);
  }
  const live = (
    db
      .prepare(
        `SELECT count(*) AS n FROM tasks t JOIN sessions s ON s.task_id = t.id
         WHERE t.parent_task_id = ? AND s.status != 'stopped'`,
      )
      .get(parent.id) as { n: number }
  ).n;
  if (live >= MAX_LIVE_CHILDREN && !input.after?.length) {
    throw new TamError(
      "LIMIT",
      `#${parent.id} already has ${live} subtasks running (the limit is ${MAX_LIVE_CHILDREN})`,
      "wait for one to hand back, or pass `after` so this one starts when an earlier one finishes",
    );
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
  if (input.flow) resolveFlow(input.flow); // fail before creating anything
  const child = createTask(db, {
    goalId: parent.goalId,
    parentTaskId: parent.id,
    title: input.title,
    instructions,
  });
  if (input.flow) {
    queueFlow(db, child.id, {
      name: input.flow,
      input: `the delegated task "${child.title}" (instructions in your tandem task brief; work in this worktree and commit as you go)`,
    });
  }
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
  const initialPrompt = flowKickoff(db, child, childKickoff(child.title));
  let session: Session;
  try {
    ({ session } = launchSession(db, child.id, {
      root: mainRepoRoot(input.parentCwd),
      dbPath: input.dbPath,
      initialPrompt,
    }));
  } catch (err) {
    undoKickoff(db, child.id); // \`tandem open\` later starts the flow from its first step
    throw err;
  }
  return {
    childTaskId: child.id,
    sessionId: session.id,
    worktreePath: wt.path,
    branch: wt.branch,
    baseRef: wt.baseRef,
    warnings: wt.warnings,
  };
}
