// A task's history: its sessions (live and ended), checkpoints and handoffs, plus those
// of its subtasks, merged into one timeline. Read-only; built from the stored rows.
import { listAllCheckpoints } from "./checkpoints";
import type { Db } from "./db";
import { type FlowRun, listRuns } from "./flows";
import { listHandoffsFrom } from "./handoffs";
import { listSessions } from "./sessions";
import { listSteps, type Step } from "./steps";
import { getTask, listTasks } from "./tasks";
import type { Checkpoint, Handoff, Session, Task } from "./types";
import { listVerifications, type Verification, verificationText } from "./verify";

export interface TaskHistory {
  task: Task;
  /** Oldest first. */
  sessions: Session[];
  /** Oldest first. */
  checkpoints: Checkpoint[];
  /** Handoffs this task submitted to its parent. */
  handoffs: Handoff[];
  /** tam's re-runs of checkpoint verification commands, oldest first. */
  verifications: Verification[];
  /** Skill steps, oldest first. */
  steps: Step[];
  /** Flow runs, oldest first. */
  runs: FlowRun[];
  children: TaskHistory[];
}

export type HistoryKind =
  | "created"
  | "session-start"
  | "session-end"
  | "live"
  | "checkpoint"
  | "verify"
  | "handoff"
  | "step"
  | "flow";

export interface HistoryEntry {
  at: string;
  taskId: number;
  /** 0 for the task asked about, 1 for its children, and so on. */
  depth: number;
  kind: HistoryKind;
  text: string;
}

const ALL = ["open", "closed", "archived"] as const;

export function getTaskHistory(db: Db, taskId: number): TaskHistory {
  const task = getTask(db, taskId);
  return {
    task,
    sessions: listSessions(db, { taskId }),
    checkpoints: listAllCheckpoints(db, taskId),
    handoffs: listHandoffsFrom(db, taskId),
    verifications: listVerifications(db, taskId),
    steps: listSteps(db, taskId),
    runs: listRuns(db, taskId),
    children: listTasks(db, { parentTaskId: taskId, lifecycles: [...ALL] }).map((c) =>
      getTaskHistory(db, c.id),
    ),
  };
}

/** "40s", "5m", "1h 12m", "2d 3h". */
export function formatDuration(fromIso: string, toIso: string): string {
  return formatMs(Date.parse(toIso) - Date.parse(fromIso));
}

/** A millisecond span as "40s", "5m", "1h 12m", "2d 3h". */
export function formatMs(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

/** Total time agents were running for this task (live sessions count up to `now`). */
export function agentTime(sessions: Session[], now = new Date().toISOString()): number {
  return sessions.reduce(
    (ms, s) => ms + Math.max(0, Date.parse(s.endedAt ?? now) - Date.parse(s.startedAt)),
    0,
  );
}

function checkpointText(cp: Checkpoint): string {
  const done = cp.completed[0];
  const next = cp.nextSteps[0];
  const parts = [
    done ? `${done}${cp.completed.length > 1 ? ` (+${cp.completed.length - 1})` : ""}` : null,
    next ? `next: ${next}` : null,
    cp.blockers.length ? `${cp.blockers.length} blocker(s)` : null,
  ].filter(Boolean);
  return `checkpoint${cp.kind === "auto" ? " (auto)" : ""}: ${parts.join(" · ") || "saved"}`;
}

function stepText(s: Step): string {
  const how = s.mode === "auto" ? " (auto)" : "";
  const result = s.summary ? `: ${s.summary}` : "";
  return `step ${s.skill}${how} ${s.status}${result}${s.output ? ` → ${s.output}` : ""}`;
}

/** Every event in the history, oldest first; children's events are interleaved by time. */
export function historyEntries(h: TaskHistory, now = new Date().toISOString()): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const walk = (node: TaskHistory, depth: number) => {
    const { task } = node;
    const add = (at: string, kind: HistoryKind, text: string) =>
      out.push({ at, taskId: task.id, depth, kind, text });
    add(
      task.createdAt,
      "created",
      depth === 0 ? `created: ${task.title}` : `subtask created: ${task.title}`,
    );
    node.sessions.forEach((s, i) => {
      const n = i + 1;
      add(
        s.startedAt,
        "session-start",
        `session ${n} started${s.agent !== "claude" ? ` (${s.agent})` : ""}`,
      );
      if (s.status === "stopped") {
        const end = s.endedAt ?? s.updatedAt;
        add(
          end,
          "session-end",
          s.exitReason === "rolled over"
            ? `session ${n} rolled over after ${formatDuration(s.startedAt, end)}: its context was nearly full, so a fresh session continued from its summary`
            : `session ${n} ended after ${formatDuration(s.startedAt, end)}${s.exitReason ? ` (${s.exitReason})` : ""}`,
        );
      } else {
        add(
          now,
          "live",
          `session ${n} running ${formatDuration(s.startedAt, now)}, now ${s.status}`,
        );
      }
    });
    for (const cp of node.checkpoints) add(cp.createdAt, "checkpoint", checkpointText(cp));
    for (const v of node.verifications) add(v.ranAt, "verify", verificationText(v));
    for (const st of node.steps ?? []) add(st.createdAt, "step", stepText(st));
    for (const run of node.runs ?? []) {
      add(run.createdAt, "flow", `flow ${run.name} started (${run.skills.join(" → ")})`);
      if (run.status !== "running" && run.status !== "queued") {
        add(
          run.updatedAt,
          "flow",
          `flow ${run.name} ${run.status}${run.reason ? `: ${run.reason}` : ""}`,
        );
      }
    }
    for (const hd of node.handoffs) {
      add(
        hd.createdAt,
        "handoff",
        `handed off to #${hd.parentTaskId}: ${hd.outcome} — ${hd.summary}`,
      );
    }
    for (const c of node.children) walk(c, depth + 1);
  };
  walk(h, 0);
  // Stable sort: same-instant events keep their insertion order (created → started → …).
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.i - b.i))
    .map(({ e }) => e);
}

/** One-character marker per entry kind, shared by the CLI and the sidebar. */
export const HISTORY_SYMBOL: Record<HistoryKind, string> = {
  created: "+",
  "session-start": "▶",
  "session-end": "■",
  live: "●",
  checkpoint: "◆",
  verify: "↻",
  handoff: "↩",
  step: "▸",
  flow: "»",
};

/** Local "MM-DD HH:MM" for an ISO timestamp. */
export function shortTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
