// The task context and the concise brief a new session starts from.
import { existsSync } from "node:fs";
import { type Dependency, dependenciesOf } from "./chains";
import { getLatestCheckpoint } from "./checkpoints";
import type { Db } from "./db";
import { listHandoffs } from "./handoffs";
import { mainRepoRoot } from "./launch";
import { findSession, getActiveSession } from "./sessions";
import { type DocMode, readStyle, STYLE_FILE } from "./style";
import { findTask, getGoal, getTask, listTasks } from "./tasks";
import type { Checkpoint, Goal, Handoff, SessionStatus, Task } from "./types";
import { latestVerification, type Verification, verificationBrief } from "./verify";

export interface ChildSummary {
  id: number;
  title: string;
  lifecycle: Task["lifecycle"];
  status: SessionStatus | null;
}

export interface TaskContext {
  task: Task;
  goal: Goal;
  parent: Pick<Task, "id" | "title"> | null;
  children: ChildSummary[];
  latestCheckpoint: Checkpoint | null;
  /** The conversation that wrote that checkpoint, for details it left out. */
  previousTranscript?: string | null;
  /** tam's latest re-run of that checkpoint's verification commands, if any. */
  latestVerification: Verification | null;
  /** Tasks this one waited for (a chain), with their results. */
  after: Dependency[];
  /** Child results not yet delivered to this task. Reading them does not deliver them. */
  pendingHandoffs: Handoff[];
  worktree: { path: string; branch: string | null; baseRef: string | null } | null;
  /** The repo's style guide, if it has one (what the write step follows). */
  style?: { path: string; mode: DocMode | null } | null;
  brief: string;
}

export function getTaskContext(db: Db, taskId: number): TaskContext {
  const task = getTask(db, taskId);
  const parentTask = task.parentTaskId === null ? undefined : findTask(db, task.parentTaskId);
  const cp = getLatestCheckpoint(db, task.id) ?? null;
  const ctx: Omit<TaskContext, "brief"> = {
    task,
    goal: getGoal(db, task.goalId),
    parent: parentTask ? { id: parentTask.id, title: parentTask.title } : null,
    children: listTasks(db, {
      parentTaskId: task.id,
      lifecycles: ["open", "closed", "archived"],
    }).map((c) => ({
      id: c.id,
      title: c.title,
      lifecycle: c.lifecycle,
      status: getActiveSession(db, c.id)?.status ?? null,
    })),
    latestCheckpoint: cp,
    previousTranscript: transcriptOf(db, cp),
    latestVerification: cp ? (latestVerification(db, cp.id) ?? null) : null,
    after: dependenciesOf(db, task.id),
    pendingHandoffs: listHandoffs(db, task.id, { unreadOnly: true }),
    worktree: task.worktreePath
      ? { path: task.worktreePath, branch: task.branch, baseRef: task.baseRef }
      : null,
    style: styleFor(task),
  };
  return { ...ctx, brief: buildBrief(ctx) };
}

const bullets = (items: string[]) => items.map((i) => `- ${i}`);

export function formatCheckpoint(cp: Checkpoint): string[] {
  const g = cp.git;
  const where = [
    g.branch ? `branch ${g.branch}` : null,
    g.commit ? `@ ${g.commit.slice(0, 7)}` : null,
    g.dirty ? "with uncommitted changes" : null,
  ]
    .filter(Boolean)
    .join(" ");
  const lines = [`## Last checkpoint (${cp.createdAt}${where ? `, ${where}` : ""})`];
  const section = (title: string, items: string[]) => {
    if (items.length) lines.push(`${title}:`, ...items);
  };
  section("The person's requests (latest last)", bullets(cp.requests));
  if (cp.requests.some((r) => r.includes("UNRESOLVED"))) {
    lines.push(
      "Ask the person about each UNRESOLVED request before acting on it; the latest instruction wins otherwise.",
    );
  }
  if (cp.current) lines.push(`In progress: ${cp.current}`);
  section("Completed", bullets(cp.completed));
  section("Decisions", bullets(cp.decisions));
  section("Tried and failed", bullets(cp.tried));
  section("Files", bullets(cp.files));
  section(
    "Verification",
    cp.verification.map(
      (v) => `- \`${v.command}\`: ${v.result.replace("_", " ")}${v.note ? ` (${v.note})` : ""}`,
    ),
  );
  section("Blockers", bullets(cp.blockers));
  section(
    "Next steps",
    cp.nextSteps.map((s, i) => `${i + 1}. ${s}`),
  );
  if (cp.notes) lines.push(`Notes: ${cp.notes}`);
  return lines;
}

export function formatHandoff(h: Handoff, childTitle?: string): string {
  const ref = [h.gitBranch, h.gitCommit?.slice(0, 7)].filter(Boolean).join(" @ ");
  return `- Child #${h.childTaskId}${childTitle ? ` "${childTitle}"` : ""} — ${h.outcome}${ref ? ` (${ref})` : ""}: ${h.summary}`;
}

function transcriptOf(db: Db, cp: Checkpoint | null): string | null {
  if (!cp?.sessionId) return null;
  const path = findSession(db, cp.sessionId)?.transcriptPath;
  return path && existsSync(path) ? path : null;
}

/** The style guide in the task's checkout; never fails the brief. */
function styleFor(task: Task): TaskContext["style"] {
  try {
    const g = readStyle(task.worktreePath ?? mainRepoRoot(process.cwd()));
    return g ? { path: STYLE_FILE, mode: g.mode } : null;
  } catch {
    return null;
  }
}

export function buildBrief(ctx: Omit<TaskContext, "brief">): string {
  const { task, goal, parent, children, latestCheckpoint, pendingHandoffs, worktree } = ctx;
  const { latestVerification: verification, after } = ctx;
  const lines = [`# tandem task #${task.id}: ${task.title}`, `Goal: ${goal.title}`];
  if (parent) {
    lines.push(
      `Delegated by parent task #${parent.id}: ${parent.title}`,
      "When you finish (or get blocked), commit your work and call submit_handoff with the outcome and a short summary; the parent receives it automatically.",
    );
  }
  if (worktree) {
    const extra = [
      worktree.branch && `branch ${worktree.branch}`,
      worktree.baseRef && `from ${worktree.baseRef.slice(0, 7)}`,
    ]
      .filter(Boolean)
      .join(", ");
    lines.push(`Worktree: ${worktree.path}${extra ? ` (${extra})` : ""}`);
  }
  if (ctx.style) {
    lines.push(
      `Style guide: ${ctx.style.path}${ctx.style.mode ? ` (documentation mode: ${ctx.style.mode})` : ""}; follow it when writing code.`,
    );
  }
  if (task.instructions.trim()) lines.push("", "## Instructions", task.instructions.trim());
  if (after.length) {
    lines.push(
      "",
      "## Started after",
      ...after.map((d) =>
        d.handoff
          ? formatHandoff(d.handoff, d.task.title).replace("- Child ", "- ")
          : `- #${d.task.id} "${d.task.title}" — ${d.done ? "done" : "not finished yet"}`,
      ),
    );
  }
  lines.push("");
  if (latestCheckpoint) lines.push(...formatCheckpoint(latestCheckpoint));
  else lines.push("No checkpoint yet: this task is starting fresh.");
  if (ctx.previousTranscript) {
    lines.push(
      `Previous conversation: ${ctx.previousTranscript} (read it only for a detail the checkpoint lacks).`,
    );
  }
  if (verification) lines.push("", ...verificationBrief(verification));
  if (pendingHandoffs.length) {
    const titles = new Map(children.map((c) => [c.id, c.title]));
    lines.push(
      "",
      `## Child results not yet reviewed (${pendingHandoffs.length})`,
      ...pendingHandoffs.map((h) => formatHandoff(h, titles.get(h.childTaskId))),
    );
  }
  const active = children.filter((c) => c.lifecycle === "open");
  if (active.length) {
    lines.push(
      "",
      "## Child tasks",
      ...active.map((c) => `- #${c.id} ${c.title} [${c.status ?? "no agent"}]`),
    );
  }
  return lines.join("\n");
}
