// delegate_task: hand a well-scoped subtask to a child agent in its own worktree.
import { z } from "zod";
import { delegateTask, getSession } from "../core";
import { defineTool } from "./server";

export const delegateTaskTool = defineTool({
  name: "delegate_task",
  description: [
    "Delegate a well-scoped subtask to a new child agent. Tandem creates a child task, a git",
    "branch + worktree (from your last commit, or baseRef), and starts a Claude Code",
    "session there that begins working immediately. Commit first if the child needs your",
    "latest changes. Give complete, self-contained instructions: the child sees only them",
    "and the files. Its result (submit_handoff) is delivered to you on your next prompt;",
    "you don't need to wait or poll.",
  ].join(" "),
  input: {
    title: z.string().trim().min(1).max(200).describe("Short name for the subtask"),
    instructions: z
      .string()
      .trim()
      .min(1)
      .describe("What to do, constraints, and what 'done' means"),
    relevantFiles: z.array(z.string()).optional().describe("Paths the child should look at"),
    baseRef: z.string().optional().describe("Git ref to start from (default: your HEAD)"),
    after: z
      .array(z.number().int().positive())
      .optional()
      .describe(
        "Ids of earlier subtasks to wait for: this one starts by itself once they all hand back completed results, branching from the newest one's commit",
      ),
    flow: z
      .string()
      .optional()
      .describe(
        'Run a Tandem flow as the child\'s work, e.g. "default" (plan, write, test, deploy); the child hands off when it ends',
      ),
  },
  run: (ctx, args) => {
    const parentCwd = getSession(ctx.db, ctx.sessionId).cwd;
    return delegateTask(ctx.db, {
      ...args,
      parentTaskId: ctx.taskId,
      parentCwd,
      dbPath: ctx.dbPath,
    });
  },
});
