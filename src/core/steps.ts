// Skill steps: one row per run of a skill on a task. A step is "sent" when Tandem types it
// into the agent, "running" once the agent receives it (UserPromptSubmit), and done or
// blocked when the agent calls finish_step. A person typing /tandem:<skill> records one too.
import type { Db } from "./db";
import { TamError } from "./errors";
import { getActiveSession, recordSessionStatus } from "./sessions";
import { PLUGIN_NAME, resolveSkill, skillPrompt } from "./skills";
import { NOW } from "./sql";
import { getTask } from "./tasks";
import { tmux } from "./tmux";

export const STEP_STATUSES = ["sent", "running", "done", "blocked", "abandoned"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export type StepMode = "step" | "auto";

export interface Step {
  id: number;
  taskId: number;
  sessionId: string | null;
  runId: number | null;
  skill: string;
  input: string;
  mode: StepMode;
  status: StepStatus;
  output: string | null;
  summary: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface StepRow {
  id: number;
  task_id: number;
  session_id: string | null;
  run_id: number | null;
  skill: string;
  input: string;
  mode: StepMode;
  status: StepStatus;
  output: string | null;
  summary: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

const toStep = (r: StepRow): Step => ({
  id: r.id,
  taskId: r.task_id,
  sessionId: r.session_id,
  runId: r.run_id,
  skill: r.skill,
  input: r.input,
  mode: r.mode,
  status: r.status,
  output: r.output,
  summary: r.summary,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

/** Steps still in flight (sent or running). */
const OPEN = "status IN ('sent', 'running')";

export interface RecordStepInput {
  taskId: number;
  sessionId?: string | null;
  runId?: number | null;
  skill: string;
  input?: string;
  mode?: StepMode;
  status: "sent" | "running";
}

/** Record a new step. Any step still in flight on the task is marked abandoned. */
export function recordStep(db: Db, s: RecordStepInput): Step {
  return db
    .transaction(() => {
      db.prepare(
        `UPDATE steps SET status = 'abandoned', finished_at = ${NOW} WHERE task_id = ? AND ${OPEN}`,
      ).run(s.taskId);
      return toStep(
        db
          .prepare(
            `INSERT INTO steps (task_id, session_id, run_id, skill, input, mode, status, started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'running' THEN ${NOW} END) RETURNING *`,
          )
          .get(
            s.taskId,
            s.sessionId ?? null,
            s.runId ?? null,
            s.skill,
            s.input ?? "",
            s.mode ?? "step",
            s.status,
            s.status,
          ) as StepRow,
      );
    })
    .immediate();
}

export function getStep(db: Db, id: number): Step {
  const row = db.prepare("SELECT * FROM steps WHERE id = ?").get(id) as StepRow | undefined;
  if (!row) throw new TamError("NOT_FOUND", `step ${id} not found`);
  return toStep(row);
}

/** The task's step still in flight, if any. */
export function openStep(db: Db, taskId: number): Step | undefined {
  const row = db
    .prepare(`SELECT * FROM steps WHERE task_id = ? AND ${OPEN} ORDER BY id DESC LIMIT 1`)
    .get(taskId) as StepRow | undefined;
  return row ? toStep(row) : undefined;
}

/** Oldest first. */
export function listSteps(db: Db, taskId: number): Step[] {
  return (
    db.prepare("SELECT * FROM steps WHERE task_id = ? ORDER BY id").all(taskId) as StepRow[]
  ).map(toStep);
}

/** The most recent step of every task that has one, keyed by task id. */
export function latestSteps(db: Db): Map<number, Step> {
  const rows = db
    .prepare("SELECT * FROM steps WHERE id IN (SELECT MAX(id) FROM steps GROUP BY task_id)")
    .all() as StepRow[];
  return new Map(rows.map((r) => [r.task_id, toStep(r)]));
}

function markRunning(db: Db, id: number, sessionId: string | null): void {
  db.prepare(
    `UPDATE steps SET status = 'running', started_at = ${NOW}, session_id = COALESCE(?, session_id)
     WHERE id = ? AND status = 'sent'`,
  ).run(sessionId, id);
}

/**
 * The skill a prompt runs, if it is a Tandem step line: `/tandem:<skill> [input]` (Claude) or
 * `Use the Tandem skill "<skill>": ... Input: <input>` (other agents).
 */
export function parseStepPrompt(prompt: string): { skill: string; input: string } | undefined {
  const text = prompt.trim();
  const slash = new RegExp(`^/${PLUGIN_NAME}:([a-z0-9][a-z0-9-]*)(?:\\s+([\\s\\S]*))?$`).exec(text);
  if (slash) return { skill: slash[1] as string, input: (slash[2] ?? "").trim() };
  const plain = /^Use the Tandem skill "([a-z0-9][a-z0-9-]*)":.*?(?: Input: ([\s\S]*))?$/.exec(
    text,
  );
  if (plain) return { skill: plain[1] as string, input: (plain[2] ?? "").trim() };
  return undefined;
}

/**
 * UserPromptSubmit: a step line reached the agent. Confirms the step Tandem sent, or
 * records one the user typed. Returns the running step, or nothing for other prompts.
 */
export function noteStepPrompt(
  db: Db,
  taskId: number,
  sessionId: string,
  prompt: string,
): Step | undefined {
  const parsed = parseStepPrompt(prompt);
  if (!parsed) return undefined;
  // read and write as one: another hook can record a step between the two
  return db
    .transaction(() => {
      const sent = openStep(db, taskId);
      if (sent?.status === "sent" && sent.skill === parsed.skill) {
        markRunning(db, sent.id, sessionId);
        return getStep(db, sent.id);
      }
      if (
        sent?.status === "running" &&
        sent.skill === parsed.skill &&
        sent.sessionId === sessionId
      ) {
        return sent; // the same prompt submitted twice
      }
      return recordStep(db, { taskId, sessionId, ...parsed, status: "running" });
    })
    .immediate();
}

export interface FinishStepInput {
  taskId: number;
  sessionId: string;
  summary: string;
  outcome: "done" | "blocked";
  output?: string;
  /** Which skill finished; used when no step was recorded (e.g. a skill read by hand). */
  skill?: string;
}

/** finish_step: close the task's step in flight, recording one first if there is none. */
export function finishStep(db: Db, f: FinishStepInput): Step {
  return db
    .transaction(() => {
      // the step in flight is the one finishing, whatever name the agent gives it (it may say
      // "tandem:plan" or "/tandem:plan"); recording another would abandon a flow's step
      let step = openStep(db, f.taskId);
      if (!step) {
        step = recordStep(db, {
          taskId: f.taskId,
          sessionId: f.sessionId,
          skill: f.skill?.replace(/^\/?(?:tandem:)?/, "") || "unknown",
          status: "running",
        });
      }
      db.prepare(
        `UPDATE steps SET status = ?, summary = ?, output = ?, finished_at = ${NOW},
         started_at = COALESCE(started_at, ${NOW}), session_id = COALESCE(session_id, ?)
       WHERE id = ?`,
      ).run(f.outcome, f.summary, f.output ?? null, f.sessionId, step.id);
      return getStep(db, step.id);
    })
    .immediate();
}

// ---- typing a step into a running agent ----

/** Block the thread for `ms` (core operations are synchronous). */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Type one line into a pane the way a person would: the text literally, a short pause,
 * then Enter on its own (sent together, a TUI can take the Enter as part of a paste).
 */
export function typeLine(paneId: string, line: string): void {
  // tmux reads an argument ending in ";" as a command separator (and "\\;" as ";")
  const text = line.replace(/[\r\n]+/g, " ").replace(/;$/, "; ");
  tmux("send-keys", "-t", paneId, "-l", text);
  sleepSync(150);
  tmux("send-keys", "-t", paneId, "Enter");
}

export interface SendStepOptions {
  /** How long to wait for the agent to confirm the prompt arrived. */
  timeoutMs?: number;
  /** Resend Enter this often until it's confirmed (a starting agent can drop it). */
  retryMs?: number;
  mode?: StepMode;
  runId?: number | null;
}

export interface SendStepResult {
  step: Step;
  line: string;
  /** True once the agent reported receiving the prompt (or it can't report). */
  confirmed: boolean;
}

/**
 * Type a skill's step line into the task's live agent and wait until its UserPromptSubmit
 * hook confirms it. Refuses while the agent is busy or waiting on a permission dialog:
 * typed text would queue unpredictably or answer the dialog.
 */
export function sendStep(
  db: Db,
  taskId: number,
  skill: string,
  input: string,
  opts: SendStepOptions = {},
): SendStepResult {
  const task = getTask(db, taskId);
  checkStep(db, taskId, skill);
  const session = getActiveSession(db, taskId);
  if (!session?.tmuxPane) {
    throw new TamError(
      "NOT_FOUND",
      `task #${taskId} has no live agent`,
      `\`tandem step ${taskId} ${skill}\` starts one`,
    );
  }
  const reports = task.agent === "claude"; // only Claude sessions have hooks today
  const line = skillPrompt(task.agent, skill, input);
  const step = recordStep(db, {
    taskId,
    sessionId: session.id,
    runId: opts.runId,
    skill,
    input,
    mode: opts.mode,
    status: reports ? "sent" : "running",
  });
  try {
    typeLine(session.tmuxPane, line);
  } catch (err) {
    db.prepare("UPDATE steps SET status = 'abandoned' WHERE id = ?").run(step.id);
    throw err;
  }
  if (!reports) {
    recordSessionStatus(db, session.id, "working");
    return { step, line, confirmed: true };
  }
  const confirmed = waitForRunning(db, session.tmuxPane, step.id, opts);
  return { step: getStep(db, step.id), line, confirmed };
}

/** Poll until the step is no longer "sent", pressing Enter again every `retryMs`. */
export function waitForRunning(
  db: Db,
  paneId: string | null,
  stepId: number,
  opts: SendStepOptions = {},
): boolean {
  const timeout = opts.timeoutMs ?? 30_000;
  const retry = opts.retryMs ?? 5_000;
  const start = Date.now();
  let lastEnter = start;
  while (Date.now() - start < timeout) {
    if (getStep(db, stepId).status !== "sent") return true;
    if (paneId && Date.now() - lastEnter >= retry) {
      try {
        tmux("send-keys", "-t", paneId, "Enter");
      } catch {
        return false; // the pane is gone
      }
      lastEnter = Date.now();
    }
    sleepSync(100);
  }
  return getStep(db, stepId).status !== "sent";
}

/**
 * Throws if the step can't run now: the skill is unknown or off, or the task's agent is
 * busy or waiting on a dialog (agents without hooks always look busy, so they're let through).
 */
export function checkStep(db: Db, taskId: number, skill: string): void {
  const task = getTask(db, taskId);
  checkSkill(skill);
  const session = getActiveSession(db, taskId);
  if (!session || task.agent !== "claude") return;
  if (session.status === "working" || session.status === "waiting") {
    throw new TamError(
      "CONFLICT",
      `task #${taskId}'s agent is ${session.status === "working" ? "busy" : "waiting for you"}`,
      session.status === "working"
        ? "wait until it finishes its turn, then run the step again"
        : `answer it first (\`tandem open ${taskId}\`)`,
    );
  }
}

/** A skill must exist and be enabled to run as a step. */
export function checkSkill(name: string): void {
  const skill = resolveSkill(name);
  if (!skill.enabled) {
    throw new TamError(
      "INVALID_INPUT",
      `skill ${name} is turned off`,
      `turn it back on with \`tandem skills restore ${name}\``,
    );
  }
}
