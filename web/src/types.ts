export type Stage = "Plan" | "Write" | "Test" | "Deploy";

export interface GoalMeta {
  slug: string;
  title: string;
  createdAt: string;
  subtaskCount: number;
  stage: Stage;
  branch: string | null;
  open: boolean;
}

export interface SubtaskDoc {
  slug: string;
  title: string;
  content: string;
}

export interface GoalDetail {
  ok: boolean;
  error?: string;
  slug: string;
  title: string;
  stage: Stage;
  branch: string | null;
  open: boolean;
  doc: string;
  suggestions: { title: string; description: string }[];
  subtasks: SubtaskDoc[];
  pending: string[];
}

export interface OpenSubtask {
  goalSlug: string;
  goalTitle: string;
  subtaskSlug: string;
  title: string;
  open: boolean;
}

export type RequestStatus = "pending" | "running" | "done" | "error";
export interface CommandRequest {
  id: string;
  kind: string;
  status: RequestStatus;
  result?: string;
  error?: string;
}

/** A queued command the dashboard is currently waiting on. */
export interface Job {
  id: string;
  label: string;
}
/** The outcome of a finished job, shown until dismissed. */
export interface JobResult {
  label: string;
  status: string;
  text: string;
}
