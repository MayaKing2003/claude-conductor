// finish_step: report that a Baton skill step is finished, with its result.
import { z } from "zod";
import { finishStep } from "../core";
import { defineTool } from "./server";

export const finishStepTool = defineTool({
  name: "finish_step",
  description: [
    "Report that the Baton skill you were running (/baton:<skill>) is finished. Call it once,",
    "as the skill's last action. summary: one or two sentences on what the step produced.",
    "outcome: done, or blocked if you could not finish (say why in summary). output: path of",
    "the file the step wrote (a plan, a report), if any; the next step reads it.",
  ].join(" "),
  input: {
    summary: z.string().min(1),
    outcome: z.enum(["done", "blocked"]),
    output: z.string().optional(),
    skill: z.string().optional().describe("the skill's name, e.g. plan"),
  },
  run: (ctx, args) => {
    const step = finishStep(ctx.db, { ...args, taskId: ctx.taskId, sessionId: ctx.sessionId });
    return { stepId: step.id, skill: step.skill, status: step.status };
  },
});
