// search_record: search every task's saved record, to answer "why is it like this?"
import { z } from "zod";
import { searchRecord } from "../core";
import { defineTool } from "./server";

export const searchRecordTool = defineTool({
  name: "search_record",
  description: [
    "Search the saved record of every tandem task in this project (decisions, blockers, notes,",
    "completed work, next steps, subtask handoffs) for words or a file path. Decisions rank",
    "first. Use it before changing code you didn't write, to learn why it is the way it is.",
  ].join(" "),
  input: {
    terms: z
      .array(z.string())
      .min(1)
      .describe('Words or paths; all must match, e.g. ["src/auth.ts"]'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Most results to return (default 20)"),
  },
  run: (ctx, { terms, limit }) => ({ hits: searchRecord(ctx.db, terms, limit ?? 20) }),
});
