// get_task_context: recover the task's instructions and saved progress.
import { getTaskContext } from "../core";
import { defineTool } from "./server";

export const getTaskContextTool = defineTool({
  name: "get_task_context",
  description: [
    "Get your current tandem task: its goal, instructions, the latest checkpoint (completed",
    "work, decisions, verification, blockers, next steps), child tasks and any child",
    "results not yet reviewed, plus a concise `brief` summarizing all of it.",
    "Call this when you start or resume work on the task.",
  ].join(" "),
  input: {},
  run: (ctx) => getTaskContext(ctx.db, ctx.taskId),
});
