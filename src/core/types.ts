// Domain types and the Zod input schemas shared by the CLI and MCP tools.
import { z } from "zod";
import {
  CHECKPOINT_KINDS,
  HANDOFF_OUTCOMES,
  type SESSION_STATUSES,
  type TASK_LIFECYCLES,
} from "./schema";

export type TaskLifecycle = (typeof TASK_LIFECYCLES)[number];
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export type HandoffOutcome = (typeof HANDOFF_OUTCOMES)[number];
export type CheckpointKind = (typeof CHECKPOINT_KINDS)[number];

const title = z.string().trim().min(1, "must not be empty").max(200);
const id = z.number().int().positive();
const items = z.array(z.string().trim().min(1)).default([]);

// ---- inputs ----

export const CreateGoalInput = z.object({ title });
export type CreateGoalInput = z.input<typeof CreateGoalInput>;

export const CreateTaskInput = z.object({
  goalId: id,
  title,
  instructions: z.string().default(""),
  parentTaskId: id.optional(),
});
export type CreateTaskInput = z.input<typeof CreateTaskInput>;

export const VerificationItem = z.object({
  command: z.string().trim().min(1),
  result: z.enum(["passed", "failed", "not_run"]),
  note: z.string().optional(),
});
export type VerificationItem = z.infer<typeof VerificationItem>;

/** What an agent supplies when saving a checkpoint (the agent-facing part). */
export const CheckpointContent = z.object({
  requests: items,
  current: z.string().optional(),
  completed: items,
  decisions: items,
  verification: z.array(VerificationItem).default([]),
  blockers: items,
  nextSteps: items,
  tried: items,
  files: items,
  notes: z.string().optional(),
});
export type CheckpointContent = z.input<typeof CheckpointContent>;

export const GitState = z.object({
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  dirty: z.boolean().nullable(),
});
export type GitState = z.infer<typeof GitState>;

export const SaveCheckpointInput = CheckpointContent.extend({
  taskId: id,
  sessionId: z.string().optional(),
  kind: z.enum(CHECKPOINT_KINDS).default("manual"),
  git: GitState.optional(),
});
export type SaveCheckpointInput = z.input<typeof SaveCheckpointInput>;

export const SubmitHandoffInput = z.object({
  childTaskId: id,
  outcome: z.enum(HANDOFF_OUTCOMES),
  summary: z.string().trim().min(1, "must not be empty"),
  checkpointId: id.optional(),
  git: GitState.pick({ branch: true, commit: true }).optional(),
});
export type SubmitHandoffInput = z.input<typeof SubmitHandoffInput>;

// ---- records ----

export interface Goal {
  id: number;
  title: string;
  createdAt: string;
}

export interface Task {
  id: number;
  goalId: number;
  parentTaskId: number | null;
  title: string;
  instructions: string;
  lifecycle: TaskLifecycle;
  branch: string | null;
  worktreePath: string | null;
  baseRef: string | null;
  /** The coding agent `tandem open` starts for it. */
  agent: AgentName;
  createdAt: string;
  updatedAt: string;
}

export const AGENT_NAMES = ["claude", "codex", "gemini"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export interface Session {
  id: string;
  taskId: number;
  agent: AgentName;
  claudeSessionId: string;
  transcriptPath: string | null;
  tmuxPane: string | null;
  cwd: string;
  status: SessionStatus;
  /** When `status` last changed (set on start and on every real status change). */
  statusChangedAt: string;
  exitReason: string | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface Checkpoint {
  id: number;
  taskId: number;
  sessionId: string | null;
  kind: CheckpointKind;
  /** The person's instructions, quoted, latest last. */
  requests: string[];
  /** What was in progress and the very next action. */
  current: string | null;
  completed: string[];
  decisions: string[];
  verification: VerificationItem[];
  blockers: string[];
  nextSteps: string[];
  /** Failed approaches, exact errors, the person's corrections. */
  tried: string[];
  /** Exact paths touched or essential to read, a few words each. */
  files: string[];
  notes: string | null;
  git: GitState;
  createdAt: string;
}

export interface Handoff {
  id: number;
  childTaskId: number;
  parentTaskId: number;
  outcome: HandoffOutcome;
  summary: string;
  checkpointId: number | null;
  gitBranch: string | null;
  gitCommit: string | null;
  deliveredAt: string | null;
  createdAt: string;
}
