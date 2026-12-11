// save_checkpoint: record structured progress for the session's task.
import { CheckpointContent, getSession, gitState, saveCheckpoint } from "../core";
import { defineTool } from "./server";

export const saveCheckpointTool = defineTool({
  name: "save_checkpoint",
  description: [
    "Save a checkpoint of your current tandem task: the summary the next session starts",
    "from (it can't see this conversation). Short strings; omit empty fields.",
    "requests: the person's instructions, quoted, latest last; a changed one as",
    "'X (replaces earlier: Y)', an unclear conflict as 'UNRESOLVED: X vs Y'.",
    "current: what is in progress and the very next action. completed: what is done and",
    "how it was checked. decisions: choices and why. tried: failed approaches, exact",
    "errors, corrections. files: exact paths touched or essential to read, a few words",
    "each. verification: commands run and passed/failed/not_run. blockers. nextSteps: in",
    "order. Update the last checkpoint rather than starting over. Git state is added",
    "automatically.",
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
