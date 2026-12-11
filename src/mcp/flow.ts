// start_flow: the flow skill (/tandem:flow) runs plan → write → test → deploy in this session.
import { z } from "zod";
import { startFlowHere } from "../core";
import { defineTool } from "./server";

export const startFlowTool = defineTool({
  name: "start_flow",
  description: [
    "Start a Tandem flow (automatic mode) on this task, in this session: the skills run in",
    "order (default plan, write, test, deploy), each starting when the last calls",
    "finish_step. input: what to build or fix, given to every step. name: a flow from the",
    "person's config (default: default). Returns the first step's instructions: follow them",
    "now. Only call it when the person ran /tandem:flow or asked for the whole cycle.",
  ].join(" "),
  input: {
    input: z.string().min(1),
    name: z.string().optional(),
  },
  run: (ctx, args) => {
    const { run, text } = startFlowHere(ctx.db, ctx.taskId, ctx.sessionId, args);
    return { flow: run.name, skills: run.skills, next: text };
  },
});
