// `tandem recap`: a task's whole record (every session's checkpoints, its subtasks' handoffs)
// as Markdown, ready to paste into a PR description or a standup. Deterministic; no LLM.
import type { Db } from "./db";
import { agentTime, formatMs, getTaskHistory, type TaskHistory } from "./history";
import { getGoal } from "./tasks";
import type { Goal } from "./types";

const unique = (items: string[]) => [...new Set(items.map((s) => s.trim()).filter(Boolean))];

function childLine(c: TaskHistory): string {
  const t = c.task;
  const h = c.handoffs.at(-1);
  if (h) {
    const ref = [h.gitBranch && `\`${h.gitBranch}\``, h.gitCommit?.slice(0, 7)]
      .filter(Boolean)
      .join(" @ ");
    return `- #${t.id} ${t.title} — **${h.outcome}**${ref ? ` (${ref})` : ""}: ${h.summary}`;
  }
  const live = c.sessions.find((s) => s.status !== "stopped");
  const state = t.lifecycle !== "open" ? t.lifecycle : live ? `agent ${live.status}` : "no agent";
  return `- #${t.id} ${t.title} — ${state}, hasn't reported back yet`;
}

export function recapFromHistory(
  h: TaskHistory,
  goal: Goal,
  now = new Date().toISOString(),
): string {
  const { task, checkpoints } = h;
  const latest = checkpoints.at(-1);
  const branch = latest?.git.branch ?? task.branch;
  const commit = latest?.git.commit?.slice(0, 7);
  const n = h.sessions.length;
  const facts = [
    `Goal: ${goal.title}`,
    task.lifecycle,
    n
      ? `${n} session${n === 1 ? "" : "s"}, ${formatMs(agentTime(h.sessions, now))} of agent time`
      : "no sessions yet",
    branch ? `\`${branch}\`${commit ? ` @ ${commit}` : ""}` : null,
  ].filter(Boolean);

  const out = [`## ${task.title} (#${task.id})`, "", facts.join(" · ")];
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push("", `### ${title}`, ...lines);
  };
  if (!latest) out.push("", "_No checkpoints saved yet._");
  section(
    "Requests",
    (latest?.requests ?? []).map((s) => `- ${s}`),
  );
  if (latest?.current) out.push("", `**In progress:** ${latest.current}`);
  section(
    "Done",
    unique(checkpoints.flatMap((c) => c.completed)).map((s) => `- ${s}`),
  );
  section(
    "Decisions",
    unique(checkpoints.flatMap((c) => c.decisions)).map((s) => `- ${s}`),
  );
  section(
    "Verification",
    (latest?.verification ?? []).map(
      (v) => `- \`${v.command}\`: ${v.result.replace("_", " ")}${v.note ? ` (${v.note})` : ""}`,
    ),
  );
  section(
    "Tried and failed",
    unique(checkpoints.flatMap((c) => c.tried)).map((s) => `- ${s}`),
  );
  section("Subtasks", h.children.map(childLine));
  section(
    "Blockers",
    (latest?.blockers ?? []).map((s) => `- ${s}`),
  );
  section(
    "Next steps",
    (latest?.nextSteps ?? []).map((s, i) => `${i + 1}. ${s}`),
  );
  if (latest?.notes) out.push("", `> ${latest.notes.replace(/\n/g, "\n> ")}`);
  return out.join("\n");
}

export function buildRecap(db: Db, taskId: number): string {
  const h = getTaskHistory(db, taskId);
  return recapFromHistory(h, getGoal(db, h.task.goalId));
}
