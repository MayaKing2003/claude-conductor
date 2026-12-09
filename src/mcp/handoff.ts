// submit_handoff: a child task reports its result to the parent.
import { z } from "zod";
import {
  CheckpointContent,
  getSession,
  getTask,
  gitState,
  HANDOFF_OUTCOMES,
  saveCheckpoint,
  sendPing,
  startReadyTasksFrom,
  submitHandoff,
} from "../core";
import { defineTool } from "./server";

export const submitHandoffTool = defineTool({
  name: "submit_handoff",
  description: [
    "Report the result of your delegated task to the parent task that created it. Commit",
    "your work first. outcome: completed | blocked | failed. summary: what you did, where",
    "(files, branch), how it was verified, and anything the parent must decide or do —",
    "a few sentences. Optionally include a checkpoint with structured details. The parent",
    "receives this automatically on its next prompt.",
  ].join(" "),
  input: {
    outcome: z.enum(HANDOFF_OUTCOMES),
    summary: z.string().trim().min(1),
    checkpoint: CheckpointContent.optional(),
  },
  run: (ctx, { outcome, summary, checkpoint }) => {
    const session = getSession(ctx.db, ctx.sessionId);
    const git = gitState(session.cwd);
    const result = ctx.db.transaction(() => {
      const cp = checkpoint
        ? saveCheckpoint(ctx.db, {
            ...checkpoint,
            taskId: ctx.taskId,
            sessionId: ctx.sessionId,
            git,
          })
        : undefined;
      const h = submitHandoff(ctx.db, {
        childTaskId: ctx.taskId,
        outcome,
        summary,
        checkpointId: cp?.id,
        git: { branch: git.branch, commit: git.commit },
      });
      const warnings =
        outcome === "completed" && git.dirty
          ? ["your worktree has uncommitted changes; the parent only sees committed work"]
          : [];
      return {
        handoffId: h.id,
        checkpointId: cp?.id ?? null,
        branch: h.gitBranch,
        commit: h.gitCommit,
        warnings,
      };
    })();
    try {
      const child = getTask(ctx.db, ctx.taskId);
      sendPing(ctx.db, {
        kind: "handoff",
        taskId: child.parentTaskId ?? child.id,
        title: child.title,
        message: `Subtask #${child.id} handed back (${outcome}): ${summary}`,
      });
    } catch {
      // best effort
    }
    // a completed result may be what a waiting sibling or other task needs to start
    const started =
      outcome === "completed" ? startReadyTasksFrom(ctx.db, session.cwd, ctx.dbPath) : [];
    return started.length ? { ...result, started } : result;
  },
});
