// finish_step: report that a Tandem skill step is finished, with its result.
import { z } from "zod";
import { activeRun, advanceRun, finishStep, getSession, getTask } from "../core";
import { defineTool } from "./server";

export const finishStepTool = defineTool({
  name: "finish_step",
  description: [
    "Report that the Tandem skill you were running (/tandem:<skill>) is finished. Call it once,",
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
    const result = { stepId: step.id, skill: step.skill, status: step.status };
    const run = activeRun(ctx.db, ctx.taskId);
    if (run?.status !== "running" || step.runId !== run.id) return result;
    if (getTask(ctx.db, ctx.taskId).agent === "claude") {
      // the Stop hook checks the step and sends the next one at the turn boundary
      return { ...result, next: "End your turn now; Tandem starts the next step of the flow." };
    }
    // agents without a Stop hook: the next step comes back here (one tracked step at a time)
    const a = advanceRun(ctx.db, run, getSession(ctx.db, ctx.sessionId).cwd, "finish");
    return {
      ...result,
      next:
        a.kind === "continue"
          ? a.text
          : a.kind === "done"
            ? "The flow is finished."
            : "The flow stopped here; tell the user why.",
    };
  },
});
