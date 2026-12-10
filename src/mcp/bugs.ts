// log_bug: save a bigger bug the test skill fixed (or gave up on) to the bug log.
import { basename } from "node:path";
import { BugInput, getSession, logBug, mainRepoRoot, openStep } from "../core";
import { defineTool } from "./server";

export const logBugTool = defineTool({
  name: "log_bug",
  description: [
    "Log a bigger bug: one that took two or more fix attempts, evidence beyond",
    "the first reproduction (logs, bisect, a smaller case), or that you handed back",
    "unsolved. Skip quick fixes. category: the kind of bug. symptom: what went wrong, as",
    "observed. rootCause: where it started (path:line). fix: what changed, or 'unsolved'.",
    "attempts: fix attempts made. missedBy: the step that should have caught it. lesson: one",
    "sentence a skill could say to prevent it. If the bug log is off, nothing is saved.",
  ].join(" "),
  input: BugInput.shape,
  run: (ctx, input) => {
    const session = getSession(ctx.db, ctx.sessionId);
    let repo = basename(session.cwd);
    try {
      repo = basename(mainRepoRoot(session.cwd));
    } catch {
      // not a git checkout: the folder name will do
    }
    const r = logBug(input, {
      repo,
      taskId: ctx.taskId,
      skill: openStep(ctx.db, ctx.taskId)?.skill,
    });
    return r.saved ? { saved: true, at: r.bug.at } : r;
  },
});
