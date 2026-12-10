// save_checkpoint: record structured progress for the session's task.
import { CheckpointContent, getSession, gitState, saveCheckpoint } from "../core";
import { defineTool } from "./server";

export const saveCheckpointTool = defineTool({
  name: "save_checkpoint",
  description: [
    "Save a checkpoint of progress on your current baton task, so any later session (or the",
    "user) can resume from it. Be concise: short bullet-style strings.",
    "completed: what is done. decisions: choices made and why. verification: commands run",
    "and whether they passed/failed/not_run. blockers: what stops progress. nextSteps: what",
    "to do next, in order. Git branch/commit/dirty state is added automatically.",
    "Save one before stopping, and after finishing a meaningful piece of work.",
  ].join(" "),
  input: CheckpointContent.shape,
  run: (ctx, content) => {
    const session = getSession(ctx.db, ctx.sessionId);
    const cp = saveCheckpoint(ctx.db, {
      ...content,
      taskId: ctx.taskId,
      sessionId: ctx.sessionId,
      kind: "manual",
      git: gitState(session.cwd),
    });
    return { checkpointId: cp.id, createdAt: cp.createdAt, git: cp.git };
  },
});
