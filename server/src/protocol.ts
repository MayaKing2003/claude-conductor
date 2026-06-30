// Shared message protocol between the server and the React web app.
//
// NOTE: this file is duplicated at web/src/protocol.ts. They are two separate
// packages, so keep the two copies in sync by hand.

/** A subtask currently being explored (or saved) by a child session. */
export interface SubtaskMeta {
  id: string;
  title: string;
  slug: string;
  description?: string;
  status: "briefed" | "running" | "idle" | "saving" | "saved" | "closing";
}

/** Saved plan files for a goal (read from disk). */
export interface GoalPlans {
  goalPlan: string | null;
  subtaskPlans: { slug: string; content: string }[];
}

/** A subtask the conductor proposed in its draft (accept → real subtask). */
export interface Suggestion {
  title: string;
  description: string;
}

/** The four code-development stages, in order (Plan → Write → Test → Deploy). */
export type Stage = "Plan" | "Write" | "Test" | "Deploy";

/** A goal in the on-disk history. */
export interface GoalMeta {
  slug: string;
  title: string;
  createdAt: string;
  subtaskCount: number;
  stage: Stage;
}

/** A previously-saved subtask in a goal folder (reloadable). */
export interface SavedSubtask {
  slug: string;
  title: string;
}

/** Messages the server pushes to the browser. */
export type ServerMsg =
  | { type: "status"; text: string }
  | { type: "claude_status"; ok: boolean }
  | { type: "goals_list"; goals: GoalMeta[] }
  | {
      type: "snapshot";
      goals: GoalMeta[];
      /** Read/write scope: the planner explores `repoRoot`; writes are scoped to `scopeDir` (relative to repoRoot). */
      scope: { repoRoot: string; scopeDir: string };
      activeGoal: { slug: string; title: string; stage: Stage } | null;
      goalDoc: string | null;
      changesDoc: string | null;
      parentLog: string;
      subtasks: SubtaskMeta[];
      savedSubtasks: SavedSubtask[];
      plans: GoalPlans;
      suggestions: Suggestion[];
      claudeOk: boolean;
      ready: boolean;
    }
  | {
      type: "goal_opened";
      slug: string;
      title: string;
      stage: Stage;
      savedSubtasks: SavedSubtask[];
      plans: GoalPlans;
      suggestions: Suggestion[];
      ready: boolean;
    }
  | { type: "goal_closed"; slug: string }
  | { type: "goal_stage_changed"; slug: string; stage: Stage }
  | { type: "goal_ready" }
  | { type: "goal_doc"; text: string }
  | { type: "changes_doc"; text: string }
  | { type: "saved_subtasks"; items: SavedSubtask[] }
  | { type: "suggested_subtasks"; items: Suggestion[] }
  | { type: "plan_saved"; scope: "goal" | "subtask"; slug?: string; content: string }
  | { type: "parent_output"; text: string }
  | { type: "parent_idle" }
  | { type: "subtask_spec_written"; id: string; title: string; slug: string; description?: string }
  | { type: "subtask_started"; id: string; title: string; slug: string; description?: string }
  | { type: "subtask_output"; id: string; text: string }
  | { type: "subtask_status"; id: string; status: SubtaskMeta["status"] }
  | { type: "subtask_closed"; id: string; reason: "user" | "saved" | "error" | "deleted" }
  | { type: "findings_ingested"; id: string; title: string }
  | { type: "command_started"; id: string; owner: string; label: string; startedAt: number }
  | {
      type: "command_finished";
      id: string;
      owner: string;
      status: "ok" | "cancelled" | "error";
      durationMs: number;
      outputTokens: number;
      costUsd: number;
    }
  | { type: "error"; text: string };

/** Messages the browser sends to the server. */
export type ClientMsg =
  | { type: "list_goals" }
  | { type: "create_goal"; title: string; description?: string }
  | { type: "create_goal_auto" }
  | { type: "open_goal"; slug: string }
  | { type: "close_goal" }
  | { type: "advance_stage"; slug: string }
  | { type: "back_stage"; slug: string }
  | { type: "parent_message"; text: string }
  | { type: "derive_goal" }
  | { type: "create_subtask"; title: string; description: string }
  | { type: "ingest_subtask"; id: string }
  | { type: "suggest_changes"; inScopeOnly?: boolean }
  | { type: "save_subtask"; id: string }
  | { type: "close_subtask"; id: string }
  | { type: "reopen_subtask"; slug: string }
  | { type: "save_plan"; scope: "goal" }
  | { type: "save_plan"; scope: "subtask"; id: string }
  | { type: "edit_plan"; scope: "goal"; instruction: string }
  | { type: "edit_plan"; scope: "subtask"; id: string; instruction: string }
  | { type: "subtask_message"; id: string; text: string }
  | { type: "cancel_command"; id: string }
  | { type: "delete_goal"; slug: string }
  | { type: "delete_subtask"; slug: string };
