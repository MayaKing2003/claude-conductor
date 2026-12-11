// submit_handoff: a child task reports its result to the parent.
import { spawn } from "node:child_process";
import { z } from "zod";
import {
  CheckpointContent,
  findTask,
  getSession,
  getTask,
  gitState,
  HANDOFF_OUTCOMES,
  listHandoffs,
  releaseLeases,
  saveCheckpoint,
  sendPing,
  startReadyTasksFrom,
  submitHandoff,
  TAM_BIN,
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
    const result = ctx.db
      .transaction(() => {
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
      })
      .immediate();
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
    if (outcome === "completed") {
      // land it once this turn ends (its own process: landing stops this agent)
      if (process.env.TAM_AUTO_LAND !== "0") {
        const lander = spawn(process.execPath, [TAM_BIN, "land", String(ctx.taskId), "--auto"], {
          cwd: session.cwd,
          detached: true,
          stdio: "ignore",
        });
        // a missing cwd fails the spawn asynchronously; unhandled, it would kill this server
        lander.on("error", () => {});
        lander.unref();
      }
    } else {
      // it won't land, so its claims on files end here
      try {
        releaseLeases(ctx.db, ctx.taskId); // and wakes whoever waited
      } catch {
        // best effort
      }
    }
    // a completed result may be what a waiting sibling or other task needs to start
    const started =
      outcome === "completed" ? startReadyTasksFrom(ctx.db, session.cwd, ctx.dbPath) : [];
    return started.length ? { ...result, started } : result;
  },
});

export const listHandoffsTool = defineTool({
  name: "list_handoffs",
  description: [
    "List results your delegated subtasks handed back. unreadOnly (default true) returns",
    "only results not yet delivered to you; false returns all of them. Reading does not",
    "mark them delivered: they still arrive on your next prompt.",
  ].join(" "),
  input: {
    unreadOnly: z.boolean().optional().describe("Only results not yet delivered (default true)"),
  },
  run: (ctx, { unreadOnly }) =>
    listHandoffs(ctx.db, ctx.taskId, { unreadOnly: unreadOnly ?? true }).map((h) => ({
      ...h,
      childTitle: findTask(ctx.db, h.childTaskId)?.title ?? null,
    })),
});
