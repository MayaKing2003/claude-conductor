// Automatic mode: a flow runs skills in order on one task. The first step is sent like a
// step-mode step; after that, each time the agent ends its turn (Stop hook) Tandem checks
// the step's gate (finish_step said done, its output file exists) and continues the agent
// with the next skill. Anything the user types that isn't the run's own step pauses it.
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { configPath, readConfig } from "./config";
import type { Db } from "./db";
import { TamError } from "./errors";
import { sendPing } from "./notify";
import { resolveSkill, skillOn, skillPrompt } from "./skills";
import { NOW, parseJsonArray } from "./sql";
import { checkSkill, listSteps, recordStep, type Step } from "./steps";
import { runStep } from "./switch";
import { getTask } from "./tasks";
import type { Session, Task } from "./types";

export const RUN_STATUSES = ["queued", "running", "paused", "done", "blocked", "stopped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface FlowRun {
  id: number;
  taskId: number;
  name: string;
  skills: string[];
  input: string;
  /** Index into `skills` of the current (or last) step. */
  position: number;
  status: RunStatus;
  /** Why it paused, blocked, or stopped. */
  reason: string | null;
  nudgedStepId: number | null;
  createdAt: string;
  updatedAt: string;
}

interface RunRow {
  id: number;
  task_id: number;
  name: string;
  skills: string;
  input: string;
  position: number;
  status: RunStatus;
  reason: string | null;
  nudged_step_id: number | null;
  created_at: string;
  updated_at: string;
}

const toRun = (r: RunRow): FlowRun => ({
  id: r.id,
  taskId: r.task_id,
  name: r.name,
  skills: parseJsonArray(r.skills),
  input: r.input,
  position: r.position,
  status: r.status,
  reason: r.reason,
  nudgedStepId: r.nudged_step_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const ACTIVE = "status IN ('queued', 'running', 'paused', 'blocked')";

export function getRun(db: Db, id: number): FlowRun {
  const row = db.prepare("SELECT * FROM flow_runs WHERE id = ?").get(id) as RunRow | undefined;
  if (!row) throw new TamError("NOT_FOUND", `flow run ${id} not found`);
  return toRun(row);
}

/** The task's run that hasn't ended (queued, running, paused, or blocked), if any. */
export function activeRun(db: Db, taskId: number): FlowRun | undefined {
  const row = db
    .prepare(`SELECT * FROM flow_runs WHERE task_id = ? AND ${ACTIVE} ORDER BY id DESC LIMIT 1`)
    .get(taskId) as RunRow | undefined;
  return row ? toRun(row) : undefined;
}

/** Oldest first. */
export function listRuns(db: Db, taskId: number): FlowRun[] {
  return (
    db.prepare("SELECT * FROM flow_runs WHERE task_id = ? ORDER BY id").all(taskId) as RunRow[]
  ).map(toRun);
}

/** Each task's most recent run, keyed by task id. */
export function latestRuns(db: Db): Map<number, FlowRun> {
  const rows = db
    .prepare("SELECT * FROM flow_runs WHERE id IN (SELECT MAX(id) FROM flow_runs GROUP BY task_id)")
    .all() as RunRow[];
  return new Map(rows.map((r) => [r.task_id, toRun(r)]));
}

function setRun(
  db: Db,
  id: number,
  fields: Partial<Pick<FlowRun, "status" | "position" | "reason" | "nudgedStepId">>,
): FlowRun {
  const cols: Record<string, unknown> = {
    status: fields.status,
    position: fields.position,
    reason: fields.reason,
    nudged_step_id: fields.nudgedStepId,
  };
  const set = Object.entries(cols).filter(([, v]) => v !== undefined);
  db.prepare(
    `UPDATE flow_runs SET ${set.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ${NOW} WHERE id = ?`,
  ).run(...set.map(([, v]) => v), id);
  return getRun(db, id);
}

/** A named flow from the config (default: plan, write, test, deploy) or a list of skills. */
export function resolveFlow(name?: string, skills?: string[]): { name: string; skills: string[] } {
  const r = resolveFlowSkills(name, skills);
  if (r.skills.includes(FLOW_SKILL)) {
    throw new TamError(
      "INVALID_INPUT",
      `a flow can't contain the ${FLOW_SKILL} skill (it starts a flow)`,
      "list the skills to run instead, e.g. plan,write,test,deploy",
    );
  }
  return r;
}

/** The skill that starts a flow from inside a session (`/tandem:flow`). */
export const FLOW_SKILL = "flow";

function resolveFlowSkills(name?: string, skills?: string[]): { name: string; skills: string[] } {
  if (skills) {
    if (!skills.length)
      throw new TamError(
        "INVALID_INPUT",
        "--skills is empty",
        "name at least one skill, e.g. --skills plan,write",
      );
    for (const s of skills) checkSkill(s);
    return { name: name ?? skills.join("-"), skills };
  }
  const flows = readConfig().flows;
  const flowName = name ?? "default";
  const list = flows[flowName];
  if (!list) {
    throw new TamError(
      "NOT_FOUND",
      `no flow named ${flowName}`,
      `flows: ${Object.keys(flows).join(", ")} (they're under "flows" in ${configPath()}), or pass --skills`,
    );
  }
  // a skill you turned off is skipped (that's what \`tandem skills rm\` promises)
  const on = list.filter(skillOn);
  if (!on.length) {
    throw new TamError(
      "INVALID_INPUT",
      `every skill in flow ${flowName} is turned off`,
      `turn one back on with \`tandem skills restore <skill>\``,
    );
  }
  return { name: flowName, skills: on };
}

/** The steps this run has recorded, oldest first. */
const runSteps = (db: Db, run: FlowRun): Step[] =>
  listSteps(db, run.taskId).filter((s) => s.runId === run.id);

/** The run's latest step, if it has recorded one. */
export const lastRunStep = (db: Db, run: FlowRun): Step | undefined => runSteps(db, run).at(-1);

/**
 * A done step whose named output isn't there. An output is a file (relative to the task's
 * checkout) or a URL (a PR or release), which isn't checked.
 */
export function missingOutput(step: Step, cwd: string): boolean {
  if (!step.output || /^[a-z][a-z0-9+.-]*:\/\//i.test(step.output)) return false;
  return !existsSync(isAbsolute(step.output) ? step.output : join(cwd, step.output));
}

/** Input for a step: `mode=auto`, the run's request, and what earlier steps wrote. */
export function stepInput(run: Pick<FlowRun, "input">, outputs: string[]): string {
  return [
    "mode=auto",
    run.input.trim(),
    outputs.length ? `(earlier steps wrote: ${outputs.join(", ")})` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const outputsOf = (db: Db, run: FlowRun) =>
  runSteps(db, run)
    .filter((s) => s.status === "done" && s.output)
    .map((s) => s.output as string);

/** What a Stop-hook continuation says: plain text (hooks can't run slash commands). */
export function continuationText(run: FlowRun, index: number, input: string): string {
  const skill = run.skills[index] as string;
  const file = join(resolveSkill(skill).path, "SKILL.md");
  return [
    `[tandem] Flow "${run.name}", step ${index + 1} of ${run.skills.length}: use the Tandem skill "${skill}".`,
    `Read ${file} and follow it; wherever it says $ARGUMENTS, use: ${input}`,
    "When it's done, call finish_step and end your turn; Tandem starts the next step.",
  ].join(" ");
}

interface StartOptions {
  name?: string;
  skills?: string[];
  input?: string;
  root: string;
  dbPath: string;
  timeoutMs?: number;
}

function createRun(
  db: Db,
  taskId: number,
  flow: { name: string; skills: string[] },
  input: string,
  status: RunStatus,
): FlowRun {
  // immediate: two \`tandem flow\` commands can't both see no run and both insert one
  return db.transaction(() => insertRun(db, taskId, flow, input, status)).immediate();
}

function insertRun(
  db: Db,
  taskId: number,
  flow: { name: string; skills: string[] },
  input: string,
  status: RunStatus,
): FlowRun {
  const busy = activeRun(db, taskId);
  if (busy) {
    throw new TamError(
      "CONFLICT",
      `task #${taskId} already has a flow (${busy.name}, ${busy.status})`,
      busy.status === "running"
        ? `stop it first: \`tandem flow stop ${taskId}\``
        : `continue it with \`tandem flow resume ${taskId}\` or end it with \`tandem flow stop ${taskId}\``,
    );
  }
  const row = db
    .prepare(
      "INSERT INTO flow_runs (task_id, name, skills, input, status) VALUES (?, ?, ?, ?, ?) RETURNING *",
    )
    .get(taskId, flow.name, JSON.stringify(flow.skills), input, status) as RunRow;
  return toRun(row);
}

/** `tandem flow`: start a run and send its first step. */
export function startFlow(db: Db, taskId: number, opts: StartOptions) {
  getTask(db, taskId);
  const flow = resolveFlow(opts.name, opts.skills);
  const run = createRun(db, taskId, flow, opts.input ?? "", "running");
  try {
    const sent = runStep(db, taskId, flow.skills[0] as string, stepInput(run, []), {
      ...opts,
      mode: "auto",
      runId: run.id,
    });
    return { run: getRun(db, run.id), ...sent };
  } catch (err) {
    db.prepare("DELETE FROM flow_runs WHERE id = ?").run(run.id);
    throw err;
  }
}

/** A run that starts when the task's agent starts (delegated or chained subtasks). */
export function queueFlow(
  db: Db,
  taskId: number,
  opts: { name?: string; skills?: string[]; input?: string },
): FlowRun {
  return createRun(db, taskId, resolveFlow(opts.name, opts.skills), opts.input ?? "", "queued");
}

/**
 * The first prompt for a task whose agent is about to start: its queued flow's first step
 * (recorded as sent), or `fallback`. `context` is added to the step's input.
 */
export function flowKickoff(db: Db, task: Task, fallback: string, context?: string): string {
  const run = activeRun(db, task.id);
  if (run?.status !== "queued") return fallback;
  const skill = run.skills[0] as string;
  const input = [stepInput(run, []), context ? `Context: ${context}` : ""]
    .filter(Boolean)
    .join(" ");
  recordStep(db, {
    taskId: task.id,
    runId: run.id,
    skill,
    input,
    mode: "auto",
    status: task.agent === "claude" ? "sent" : "running",
  });
  setRun(db, run.id, { status: "running" });
  return skillPrompt(task.agent, skill, input);
}

/**
 * start_flow (the flow skill): run a flow in the session that asked for it. The flow skill's
 * own step is closed, the first step is recorded as running here, and its instructions are
 * returned for the agent to follow now; the Stop hook takes it from there.
 */
export function startFlowHere(
  db: Db,
  taskId: number,
  sessionId: string,
  opts: { name?: string; skills?: string[]; input: string },
): { run: FlowRun; text: string } {
  const flow = resolveFlow(opts.name, opts.skills);
  return db
    .transaction(() => {
      const run = insertRun(db, taskId, flow, opts.input, "running");
      db.prepare(
        `UPDATE steps SET status = 'done', summary = ?, finished_at = ${NOW},
           started_at = COALESCE(started_at, ${NOW})
         WHERE task_id = ? AND skill = ? AND status IN ('sent', 'running')`,
      ).run(`started flow ${flow.name}`, taskId, FLOW_SKILL);
      const input = stepInput(run, []);
      recordStep(db, {
        taskId,
        sessionId,
        runId: run.id,
        skill: flow.skills[0] as string,
        input,
        mode: "auto",
        status: "running",
      });
      return { run, text: continuationText(run, 0, input) };
    })
    .immediate();
}

/** The agent didn't start after flowKickoff: queue the run again so the next start sends it. */
export function undoKickoff(db: Db, taskId: number): void {
  const run = activeRun(db, taskId);
  if (run?.status !== "running") return;
  db.prepare(
    "UPDATE steps SET status = 'abandoned' WHERE run_id = ? AND status IN ('sent', 'running')",
  ).run(run.id);
  setRun(db, run.id, { status: "queued", position: 0 });
}

/** `tandem flow resume`: rerun an interrupted or blocked step, or start the next one. */
export function resumeFlow(db: Db, taskId: number, opts: Omit<StartOptions, "name" | "skills">) {
  const run = activeRun(db, taskId);
  if (!run || run.status === "queued") {
    throw new TamError(
      "NOT_FOUND",
      `task #${taskId} has no flow to resume`,
      "start one: tandem flow <task>",
    );
  }
  const last = lastRunStep(db, run);
  const task = getTask(db, taskId);
  const advance = last?.status === "done" && !missingOutput(last, task.worktreePath ?? opts.root);
  const index = advance ? run.position + 1 : run.position;
  if (index >= run.skills.length) {
    return { run: setRun(db, run.id, { status: "done", reason: null }), finished: true as const };
  }
  const skill = run.skills[index] as string;
  setRun(db, run.id, { status: "running", position: index, reason: null });
  try {
    const sent = runStep(db, taskId, skill, stepInput(run, outputsOf(db, run)), {
      ...opts,
      mode: "auto",
      runId: run.id,
    });
    return { run: getRun(db, run.id), ...sent, finished: false as const };
  } catch (err) {
    setRun(db, run.id, { status: run.status, position: run.position, reason: run.reason });
    throw err;
  }
}

/** `tandem flow stop`: end the run; the agent finishes whatever it's doing but isn't continued. */
export function stopFlow(db: Db, taskId: number): FlowRun {
  const run = activeRun(db, taskId);
  if (!run) throw new TamError("NOT_FOUND", `task #${taskId} has no flow running`);
  return setRun(db, run.id, { status: "stopped", reason: "stopped by you" });
}

function halt(db: Db, run: FlowRun, status: "paused" | "blocked", reason: string): void {
  setRun(db, run.id, { status, reason });
  try {
    const task = getTask(db, run.taskId);
    sendPing(db, {
      kind: "needs-you",
      taskId: task.id,
      title: task.title,
      message: `Flow ${run.name} ${status}: ${reason}`,
    });
  } catch {
    // a ping is never worth breaking the flow
  }
}

export type Advance =
  | { kind: "none" }
  | { kind: "continue"; text: string; step?: Step }
  | { kind: "halted" }
  | { kind: "done" };

/**
 * After the agent's turn (Stop) or a finish_step from an agent without hooks: check the
 * current step's gate and decide what happens next. `cwd` resolves output paths.
 */
export function advanceRun(db: Db, run: FlowRun, cwd: string, after: "stop" | "finish"): Advance {
  // read and decide against the latest state: a \`tandem flow stop\` can land at any time
  return db.transaction(() => advance(db, getRun(db, run.id), cwd, after)).immediate();
}

function advance(db: Db, run: FlowRun, cwd: string, after: "stop" | "finish"): Advance {
  if (run.status !== "running") return { kind: "none" };
  const step = runSteps(db, run).at(-1);
  if (!step || step.status === "sent" || step.status === "abandoned") return { kind: "none" };
  if (step.status === "running") {
    if (after === "finish") return { kind: "none" };
    if (run.nudgedStepId !== step.id) {
      setRun(db, run.id, { nudgedStepId: step.id });
      return {
        kind: "continue",
        text: `[tandem] Before stopping: the Tandem step "${step.skill}" hasn't reported back. If it's finished, call finish_step (summary, outcome "done", and output if it wrote a file); if you can't finish it, call finish_step with outcome "blocked" and say why.`,
      };
    }
    halt(db, run, "paused", `step ${step.skill} ended without reporting (finish_step)`);
    return { kind: "halted" };
  }
  if (step.status === "blocked") {
    halt(db, run, "blocked", `${step.skill} is blocked: ${step.summary ?? "no reason given"}`);
    return { kind: "halted" };
  }
  // done: the output it named must exist
  if (missingOutput(step, cwd)) {
    halt(db, run, "blocked", `${step.skill} named ${step.output}, which doesn't exist`);
    return { kind: "halted" };
  }
  // a skill turned off or removed since the flow started is skipped, as it is at the start
  let next = run.position + 1;
  while (next < run.skills.length && !skillOn(run.skills[next] as string)) next++;
  if (next >= run.skills.length) {
    setRun(db, run.id, { status: "done", reason: null });
    const task = getTask(db, run.taskId);
    try {
      sendPing(db, {
        kind: "flow",
        taskId: task.id,
        title: task.title,
        message: `Flow ${run.name} finished: ${run.skills.join(" → ")}`,
      });
    } catch {
      // best effort
    }
    if (task.parentTaskId !== null) {
      return {
        kind: "continue",
        text: `[tandem] Flow "${run.name}" is finished. Commit your work, then call submit_handoff with what you did and the outputs: ${outputsOf(db, run).join(", ") || "none"}.`,
      };
    }
    return { kind: "done" };
  }
  const input = stepInput(run, outputsOf(db, run));
  const created = recordStep(db, {
    taskId: run.taskId,
    sessionId: step.sessionId,
    runId: run.id,
    skill: run.skills[next] as string,
    input,
    mode: "auto",
    status: "running", // a continuation doesn't fire UserPromptSubmit; it's received now
  });
  setRun(db, run.id, { position: next });
  return { kind: "continue", text: continuationText(run, next, input), step: created };
}

/** Stop hook: the continuation text if the task's flow goes on. */
export function flowOnStop(db: Db, session: Session): string | undefined {
  const run = activeRun(db, session.taskId);
  if (!run) return undefined;
  const a = advanceRun(db, run, session.cwd, "stop");
  return a.kind === "continue" ? a.text : undefined;
}

/**
 * UserPromptSubmit: the user typed something. Unless it's the run's own step (Tandem
 * typed it), the run pauses: the person is steering now (step mode).
 */
export function flowOnPrompt(
  db: Db,
  taskId: number,
  noted: Step | undefined,
  prompt?: string,
): void {
  const run = activeRun(db, taskId);
  if (run?.status !== "running") return;
  if (noted && noted.runId === run.id) return;
  if (!noted && prompt?.startsWith("[tandem]")) return; // Tandem typed it (a wake-up), not the person
  setRun(db, run.id, {
    status: "paused",
    reason: noted ? `you ran ${noted.skill} by hand` : "you typed a message",
  });
}

/** One line: `plan ✓ write ● test · deploy` (‖ paused, ✗ blocked). */
export function runLine(db: Db, run: FlowRun): string {
  return formatRunLine(run, lastRunStep(db, run)?.status);
}

/** runLine from the run's last step status, for callers that loaded it already. */
export function formatRunLine(run: FlowRun, last: Step["status"] | undefined): string {
  const current =
    last === "done"
      ? "✓"
      : last === "blocked"
        ? "✗"
        : run.status === "running" || run.status === "queued"
          ? "●"
          : run.status === "done"
            ? "✓"
            : "‖";
  return run.skills
    .map((skill, i) => `${skill} ${i < run.position ? "✓" : i === run.position ? current : "·"}`)
    .join(" ");
}
